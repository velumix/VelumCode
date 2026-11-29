"""Full Velum Code token optimizer — all 8 next improvements.

Covers: observability, dedup, classifier routing, incremental context,
TTL manager, blackboard, semantic cache, tool batching + prompt codec.
Stdlib-only, offline-safe.

Usage:
  from optimizer_full import FullOptimizer
  opt = FullOptimizer(...)
  prompt = opt.build_prompt(...)
  report = opt.log_turn(...)
"""
from __future__ import annotations

import difflib
import hashlib
import json
import time
from dataclasses import dataclass, field, asdict
from typing import Any, Callable

# ---------- helpers ----------
def _h(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()[:12]

def _tokens_est(s: str) -> int:
    return max(1, len(s) // 4)

# ---------- 1. Cache observability ----------
@dataclass
class TurnLog:
    turn_id: int
    prefix_hash: str
    total_input: int
    cache_read: int
    cache_write: int = 0
    hit_rate: float = 0.0
    bust_block: str | None = None

class CacheObservability:
    """Tracks per-turn cache hits and prefix bust causes."""
    def __init__(self):
        self.logs: list[TurnLog] = []
        self._last_hash = ""
        self._last_blocks: dict[str, str] = {}

    def log(self, prefix_hash: str, blocks: dict[str, str],
            total_input: int, cache_read: int, cache_write: int = 0) -> TurnLog:
        bust: str | None = None
        if self._last_hash and prefix_hash != self._last_hash:
            for k in blocks:
                if blocks[k] != self._last_blocks.get(k):
                    bust = k
                    break
            if bust is None:
                bust = "unknown"
        hit = (cache_read / total_input) if total_input else 0
        row = TurnLog(len(self.logs)+1, prefix_hash, total_input, cache_read, cache_write, round(hit, 4), bust)
        self.logs.append(row)
        self._last_hash = prefix_hash
        self._last_blocks = dict(blocks)
        return row

    def summary(self) -> dict:
        if not self.logs:
            return {"turns": 0}
        avg = sum(r.hit_rate for r in self.logs) / len(self.logs)
        busts = sum(1 for r in self.logs if r.bust_block)
        return {"turns": len(self.logs), "avg_hit_rate": round(avg, 4),
                "bust_count": busts, "logs": [asdict(r) for r in self.logs]}

# ---------- 2. Dedup repeated context ----------
class ContextDeduper:
    """Detects identical / near-identical tool results and file excerpts."""
    def __init__(self, sim_threshold: float = 0.92):
        self.threshold = sim_threshold
        self._seen: list[str] = []

    def dedup(self, texts: list[str]) -> tuple[list[str], int, float]:
        kept: list[str] = []
        saved = 0
        for t in texts:
            if t.strip() in [k.strip() for k in kept]:
                saved += _tokens_est(t)
                continue
            dup = False
            for k in kept:
                if difflib.SequenceMatcher(None, t[:500], k[:500]).ratio() > self.threshold:
                    dup = True
                    saved += _tokens_est(t)
                    break
            if not dup:
                kept.append(t)
                self._seen.append(t)
        return kept, saved, (saved / max(1, sum(_tokens_est(x) for x in texts)) if texts else 0)

# ---------- 3. Classifier routing ----------
@dataclass
class RouteDecision:
    tier: int  # 0 deterministic, 1 fast, 2 frontier
    reason: str
    model: str

class ClassifierRouter:
    """Heuristic tier router with escalation."""
    def __init__(self, cheap_model="bonsai-fast", frontier_model="muse"):
        self.cheap = cheap_model
        self.frontier = frontier_model

    def classify(self, task: str, diff_lines: int = 0, files: int = 1, retry: int = 0) -> RouteDecision:
        low = task.lower()
        # Tier 0 deterministic
        if any(k in low for k in ("format", "lint fix", "grep", "exact replace")) and diff_lines < 20:
            return RouteDecision(0, "deterministic-mechanical", "none")
        # Tier 1 fast
        if files <= 2 and diff_lines < 150 and retry == 0 and not any(k in low for k in ("architecture", "concurrency", "security review")):
            return RouteDecision(1, "fast-cheap", self.cheap)
        if retry >= 1:
            return RouteDecision(2, f"escalate-retry-{retry}", self.frontier)
        return RouteDecision(2, "frontier-complex", self.frontier)

# ---------- 4. Incremental file context ----------
@dataclass
class IncrementalFile:
    path: str
    content: str
    version: int = 1
    last_sync: float = field(default_factory=time.time)

class IncrementalContextStore:
    """Sends changed lines + window instead of full files."""
    def __init__(self, window: int = 30):
        self.window = window
        self.files: dict[str, IncrementalFile] = {}

    def update(self, path: str, new: str) -> dict:
        old = self.files.get(path)
        if old is None:
            self.files[path] = IncrementalFile(path, new)
            return {"mode": "full", "sent_chars": len(new), "saved_pct": 0}
        old_lines = old.content.splitlines()
        new_lines = new.splitlines()
        sm = difflib.SequenceMatcher(None, old_lines, new_lines)
        changed: list[str] = []
        for tag, i1, i2, j1, j2 in sm.get_opcodes():
            if tag != "equal":
                changed.extend(new_lines[j1:j2])
        # Window around changed hunks: take slice of new doc covering changes
        if not changed:
            payload = ""
        else:
            payload = "\n".join(changed[: self.window * 2])
        saved = max(0, len(new) - len(payload))
        old.content = new
        old.version += 1
        old.last_sync = time.time()
        return {"mode": "incremental", "sent_chars": len(payload),
                "saved_pct": round(saved / max(1, len(new)) * 100, 1),
                "changed_lines": len(changed)}

# ---------- 5. TTL manager ----------
@dataclass
class TTLWindow:
    name: str
    ttl_sec: int
    last_touch: float = field(default_factory=time.time)
    pending: list[str] = field(default_factory=list)

class TTLManager:
    """Aligns batching/compaction to provider cache TTL."""
    def __init__(self, ttl_sec: int = 300, safety_margin: int = 30):
        self.ttl = ttl_sec
        self.margin = safety_margin
        self.w = TTLWindow("main", ttl_sec)

    def should_flush(self) -> bool:
        return (time.time() - self.w.last_touch) > (self.ttl - self.margin)

    def queue(self, item: str) -> None:
        self.w.pending.append(item)

    def flush(self) -> list[str]:
        out = list(self.w.pending)
        self.w.pending.clear()
        self.w.last_touch = time.time()
        return out

    def should_keepalive(self, active_work: bool) -> bool:
        return active_work and self.should_flush()

# ---------- 6. Shared blackboard ----------
class Blackboard:
    """Versioned compact key-value state shared across workers."""
    def __init__(self, max_tokens_per_key: int = 400):
        self.state: dict[str, tuple[str, int]] = {}
        self.max_tok = max_tokens_per_key

    def set(self, key: str, value: str) -> None:
        capped = value[: self.max_tok * 4]
        ver = self.state.get(key, ("", 0))[1] + 1
        self.state[key] = (capped, ver)

    def get(self, key: str, default: str = "") -> str:
        return self.state.get(key, (default, 0))[0]

    def slice_for(self, keys: list[str]) -> str:
        lines = []
        for k in keys:
            v, ver = self.state.get(k, ("", 0))
            lines.append(f"{k}@v{ver}: {v}")
        return "\n".join(lines)

    def snapshot(self) -> dict:
        return {k: {"v": v, "ver": n} for k, (v, n) in self.state.items()}

# ---------- 7. Semantic cache ----------
class SemanticCache:
    """Reuse prior answers for equivalent requests with freshness scope."""
    def __init__(self, ttl_sec: int = 3600):
        self.store: dict[str, tuple[str, float, str]] = {}  # key -> (answer, ts, scope)
        self.ttl = ttl_sec

    def _key(self, prompt: str, scope: str) -> str:
        norm = " ".join(prompt.lower().split())
        return _h(f"{scope}:{norm}")

    def get(self, prompt: str, scope: str = "repo") -> str | None:
        k = self._key(prompt, scope)
        if k not in self.store:
            return None
        ans, ts, sc = self.store[k]
        if sc != scope or (time.time() - ts) > self.ttl:
            return None
        return ans

    def put(self, prompt: str, answer: str, scope: str = "repo") -> None:
        self.store[self._key(prompt, scope)] = (answer, time.time(), scope)

# ---------- 8. Tool batching + prompt codec ----------
class ToolBatcher:
    """Combine compatible read-only lookups into one compact call."""
    def __init__(self, max_batch: int = 5):
        self.max_batch = max_batch

    def batch(self, calls: list[dict]) -> list[dict]:
        out: list[dict] = []
        buf: list[dict] = []
        for c in calls:
            if c.get("readonly") and len(buf) < self.max_batch and c.get("kind") == "search":
                buf.append(c)
            else:
                if buf:
                    out.append({"kind": "batch", "calls": buf, "count": len(buf)})
                    buf = []
                out.append(c)
        if buf:
            out.append({"kind": "batch", "calls": buf, "count": len(buf)})
        return out

class PromptCodec:
    """Compact verbose schemas/instructions to decodable shorthand."""
    def __init__(self, mapping: dict[str, str] | None = None):
        self.map = mapping or {
            "inspect_file": "f()", "workspace_search": "s()",
            "vault_search": "v()", "git_diff": "d()",
        }

    def compress(self, text: str) -> tuple[str, int]:
        out = text
        for long, short in self.map.items():
            out = out.replace(long, short)
        saved = len(text) - len(out)
        return out, saved

    def decompress(self, text: str) -> str:
        out = text
        for long, short in self.map.items():
            out = out.replace(short, long)
        return out


# ---------- Facade ----------
class FullOptimizer:
    def __init__(self, ttl_sec: int = 300):
        self.obs = CacheObservability()
        self.dedup = ContextDeduper()
        self.router = ClassifierRouter()
        self.inc = IncrementalContextStore()
        self.ttl = TTLManager(ttl_sec)
        self.bb = Blackboard()
        self.sem = SemanticCache()
        self.batch = ToolBatcher()
        self.codec = PromptCodec()
        self._turn = 0

    def build_prompt(self, prefix_parts: dict[str, str], tail: str) -> str:
        order = ["system", "tools", "repo", "brief"]
        head = "\n".join(f"[{k.upper()}]\n{prefix_parts[k]}" for k in order if k in prefix_parts)
        return head + "\n---\n" + tail

    def record_turn(self, prefix_hash: str, blocks: dict[str, str], total: int, read: int) -> TurnLog:
        return self.obs.log(prefix_hash, blocks, total, read)

    def full_report(self) -> dict:
        return {"observability": self.obs.summary(),
                "blackboard": self.bb.snapshot(),
                "semantic_entries": len(self.sem.store)}


if __name__ == "__main__":
    o = FullOptimizer()
    print(o.router.classify("format this file", 5))
    print(o.codec.compress("use inspect_file then workspace_search"))
    print("OK")
