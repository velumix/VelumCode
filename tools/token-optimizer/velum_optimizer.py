"""Velum Code token optimizer prototype.

Implements the 3 highest-ROI features for swarm cost reduction:
  1. Deterministic prefix - byte-identical head across workers for KV-cache hits
  2. Bonsai pre-compression - local compression before cloud ingestion (0 cloud tokens)
  3. Tool-output trimming - dedup + bounded excerpts

Design: stdlib-only, automatic fallback when Bonsai unreachable.
"""
from __future__ import annotations

import hashlib
import json
import re
import urllib.request
from dataclasses import dataclass, field


PREFIX_SEPARATOR = "\n--- [VELUM-PREFIX-END] ---\n"


def _sha8(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()[:8]


@dataclass
class ToolSchemas:
    """Tool schemas rendered deterministically for cache prefix."""

    tools: list[dict] = field(default_factory=list)

    def render(self) -> str:
        if not self.tools:
            return "Tools: []"
        # Stable sort by name then json dump with sort_keys
        sorted_tools = sorted(self.tools, key=lambda t: str(t.get("name", "")))
        lines = ["Tools:"]
        for t in sorted_tools:
            lines.append(json.dumps(t, sort_keys=True, ensure_ascii=False))
        return "\n".join(lines)


@dataclass
class RepoDigest:
    """Compact repo map / vault digest for prefix."""

    summary: str = ""
    file_count: int = 0

    def render(self) -> str:
        return f"RepoMap(files={self.file_count}): {self.summary.strip()}"


class DeterministicPrefix:
    """Builds a byte-identical prefix for all swarm workers.

    Format:
        [SYSTEM] -> [TOOLS] -> [REPO_MAP] -> [SHARED_BRIEF] -> SEPARATOR

    Volatile per-worker data MUST go in the tail, never here.
    """

    def __init__(self, system_prompt: str, tool_schemas: ToolSchemas,
                 repo_digest: RepoDigest, shared_brief: str):
        self.system_prompt = system_prompt.strip()
        self.tool_schemas = tool_schemas
        self.repo_digest = repo_digest
        self.shared_brief = shared_brief.strip()
        self._built: str | None = None

    def build(self) -> str:
        if self._built is not None:
            return self._built
        parts = [
            "[SYSTEM]",
            self.system_prompt,
            "",
            "[TOOLS]",
            self.tool_schemas.render(),
            "",
            "[REPO_MAP]",
            self.repo_digest.render(),
            "",
            "[SHARED_BRIEF]",
            self.shared_brief,
            "",
            PREFIX_SEPARATOR.rstrip(),
        ]
        self._built = "\n".join(parts) + "\n"
        return self._built

    def prefix_hash(self) -> str:
        return _sha8(self.build())

    def build_worker_prompt(self, volatile_tail: str) -> str:
        """Combine cached prefix with per-worker tail."""
        return self.build() + volatile_tail.strip() + "\n"

    def estimate_cache_saving(self, noncached_input: int, prefix_len: int = 4000) -> float:
        """Cheap estimator: if prefix reused, approx saving = prefix / total."""
        if noncached_input <= 0:
            return 0.0
        return max(0.0, min(1.0, prefix_len / max(noncached_input, 1)))


class ToolOutputTrimmer:
    """Trims verbose tool outputs to bounded, deduped excerpts."""

    def __init__(self, max_chars: int = 4000, max_lines: int = 80, max_matches: int = 10):
        self.max_chars = max_chars
        self.max_lines = max_lines
        self.max_matches = max_matches

    def trim(self, tool_name: str, raw: str) -> tuple[str, dict]:
        """Return (trimmed_text, stats). Never raises on empty/None-like data."""
        if raw is None:
            raw = ""
        text = str(raw)
        orig_chars = len(text)
        lines = text.splitlines()

        # Deduplicate identical consecutive lines
        deduped: list[str] = []
        prev = None
        for ln in lines:
            if ln == prev:
                continue
            deduped.append(ln)
            prev = ln

        # Extract relevant error spans
        error_spans: list[str] = []
        for ln in deduped:
            low = ln.lower()
            if any(k in low for k in ("error", "exception", "fail", "traceback", "panic")) or re.match(r"\s*at\s+.+:\d+", ln):
                error_spans.append(ln)

        stats: dict = {"orig_chars": orig_chars}

        if tool_name in ("grep", "search", "vault_search", "workspace_search"):
            # Keep top matches
            trimmed_lines = deduped[: self.max_matches]
            body = "\n".join(trimmed_lines)
            stats["mode"] = "search-topn"
            stats["kept_lines"] = len(trimmed_lines)
        elif tool_name in ("git_diff", "diff"):
            body = "\n".join(deduped[: self.max_lines])
            stats["mode"] = "diff-lines"
            stats["kept_lines"] = min(len(deduped), self.max_lines)
        elif tool_name in ("run", "test", "build", "compiler", "log"):
            if error_spans:
                body = "\n".join(error_spans[: self.max_lines])
            else:
                body = "\n".join(deduped[: self.max_lines])
            stats["mode"] = "log-errors-first"
            stats["error_lines"] = len(error_spans)
            stats["kept_lines"] = len(body.splitlines())
        else:
            body = "\n".join(deduped[: self.max_lines])
            stats["mode"] = "generic-lines"
            stats["kept_lines"] = min(len(deduped), self.max_lines)

        if len(body) > self.max_chars:
            body = body[: self.max_chars] + "\n... [truncated]"
            stats["truncated"] = True
        else:
            stats["truncated"] = False

        stats["trimmed_chars"] = len(body)
        stats["saved_chars"] = max(0, orig_chars - len(body))
        stats["saved_pct"] = round(stats["saved_chars"] / orig_chars * 100, 1) if orig_chars else 0
        return body, stats


@dataclass
class BonsaiResult:
    text: str
    via_bonsai: bool
    saved_chars: int
    elapsed_ms: int = 0


class BonsaiCompressor:
    """Local pre-compression via Bonsai-2-4B (:8090) or 27B (:8080).

    Falls back to local extractive summary if Bonsai unreachable,
    so prototype works offline. Never sends full output to cloud.
    """

    def __init__(self, base_url_fast: str = "http://127.0.0.1:8090",
                 base_url_primary: str = "http://127.0.0.1:8080",
                 timeout_sec: int = 8):
        self.fast = base_url_fast
        self.primary = base_url_primary
        self.timeout = timeout_sec

    def _try_bonsai(self, prompt: str) -> str | None:
        import time
        t0 = time.monotonic()
        for base in (self.fast, self.primary):
            try:
                req = urllib.request.Request(
                    f"{base}/v1/chat/completions",
                    data=json.dumps({
                        "model": "bonsai-fast" if "8090" in base else "bonsai-27b",
                        "messages": [{"role": "user", "content": prompt}],
                        "max_tokens": 800, "temperature": 0.2,
                    }).encode(),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    body = json.loads(resp.read().decode())
                    txt = body["choices"][0]["message"]["content"]
                    return txt
            except Exception:
                continue
        return None

    def _local_fallback(self, text: str) -> str:
        # Extractive fallback: errors + first/last lines
        lines = [l for l in text.splitlines() if l.strip()]
        errors = [l for l in lines if any(k in l.lower() for k in ("error", "fail", "exception", "panic"))]
        head = lines[:10]
        tail = lines[-5:] if len(lines) > 15 else []
        picked: list[str] = []
        for seq in (errors[:20], head, tail):
            for l in seq:
                if l not in picked:
                    picked.append(l)
        return "\n".join(picked[:30]).strip() or text[:500]

    def compress(self, tool_name: str, raw: str, max_out: int = 1200) -> BonsaiResult:
        import time
        t0 = time.monotonic()
        prompt = (
            "Compress this tool output to essentials only: errors, stack frames, file:line, "
            f"symbols. Max {max_out} chars. Tool={tool_name}\n\n---\n{raw[:20000]}\n---"
        )
        remote = self._try_bonsai(prompt)
        if remote:
            via = True
            out = remote[:max_out]
        else:
            via = False
            out = self._local_fallback(raw)[:max_out]
        elapsed = int((time.monotonic() - t0) * 1000)
        return BonsaiResult(text=out, via_bonsai=via,
                            saved_chars=max(0, len(str(raw)) - len(out)), elapsed_ms=elapsed)


def demo() -> None:
    prefix = DeterministicPrefix(
        system_prompt="You are Velum agent. Follow repo traps.",
        tool_schemas=ToolSchemas(tools=[{"name": "inspect_file"}]),
        repo_digest=RepoDigest(summary="src/ 42 files", file_count=42),
        shared_brief="Task: token cost audit. Return <200 words.",
    )
    w1 = prefix.build_worker_prompt("Worker: Cache Analyst\nDo: cache math")
    w2 = prefix.build_worker_prompt("Worker: Cost Analyst\nDo: estimate savings")
    print("prefix hash:", prefix.prefix_hash())
    print("prefix identical:", w1.split(PREFIX_SEPARATOR)[0] == w2.split(PREFIX_SEPARATOR)[0])

    trimmer = ToolOutputTrimmer()
    body, stats = trimmer.trim("run", "PASS\nFAIL test_x\n" * 200)
    print(body[:200], stats)

    comp = BonsaiCompressor().compress("run", "error boom\n" * 500)
    print(f"bonsai via={comp.via_bonsai} saved={comp.saved_chars}")


if __name__ == "__main__":
    demo()
