/**
 * Velum Code token optimizer — ported from tools/token-optimizer Python
 * prototype into the first-class VelumCode TypeScript codebase.
 *
 * Keeps the optimizer inside the repo (src/) instead of the isolated
 * tools/token-optimizer/ folder so it ships with `npm run build` and is
 * covered by `test:token-optimizer`. Pure, dependency-free, offline-safe:
 * Bonsai compression falls back to an extractive summary when unreachable.
 */

export const PREFIX_SEPARATOR = "\n--- [VELUM-PREFIX-END] ---\n";

export function fnvHash(input: string, chars: 8 | 12 = 8): string {
  // Synchronous FNV-1a 32-bit hash, expanded to 8/12 hex chars. Stable across
  // browsers and Node without needing WebCrypto for hot-path prefix checks.
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let hex = (h >>> 0).toString(16).padStart(8, "0");
  if (chars === 12) {
    let h2 = 2166136261 >>> 0;
    for (let i = input.length - 1; i >= 0; i--) {
      h2 ^= input.charCodeAt(i);
      h2 = Math.imul(h2, 16777619);
    }
    hex += (h2 >>> 0).toString(16).slice(0, 4).padStart(4, "0");
  }
  return hex.slice(0, chars);
}

export function sha8(input: string): string {
  return fnvHash(input, 8);
}

export function tokensEstimate(s: string): number {
  return Math.max(1, Math.floor(s.length / 4));
}

// ---------- Deterministic prefix (core 1) ----------
export interface ToolSchema {
  name?: string;
  [key: string]: unknown;
}

export class ToolSchemas {
  tools: ToolSchema[];
  constructor(tools: ToolSchema[] = []) {
    this.tools = tools;
  }
  render(): string {
    if (!this.tools.length) return "Tools: []";
    const sorted = [...this.tools].sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
    const lines = ["Tools:"];
    for (const t of sorted) {
      lines.push(JSON.stringify(t, Object.keys(t).sort()));
    }
    return lines.join("\n");
  }
}

export interface RepoDigestInit {
  summary?: string;
  fileCount?: number;
}

export class RepoDigest {
  summary: string;
  fileCount: number;
  constructor(init: RepoDigestInit = {}) {
    this.summary = (init.summary ?? "").trim();
    this.fileCount = init.fileCount ?? 0;
  }
  render(): string {
    return `RepoMap(files=${this.fileCount}): ${this.summary}`;
  }
}

export class DeterministicPrefix {
  systemPrompt: string;
  toolSchemas: ToolSchemas;
  repoDigest: RepoDigest;
  sharedBrief: string;
  private built: string | null = null;

  constructor(args: {
    systemPrompt: string;
    toolSchemas: ToolSchemas;
    repoDigest: RepoDigest;
    sharedBrief: string;
  }) {
    this.systemPrompt = args.systemPrompt.trim();
    this.toolSchemas = args.toolSchemas;
    this.repoDigest = args.repoDigest;
    this.sharedBrief = args.sharedBrief.trim();
  }

  build(): string {
    if (this.built !== null) return this.built;
    const parts = [
      "[SYSTEM]",
      this.systemPrompt,
      "",
      "[TOOLS]",
      this.toolSchemas.render(),
      "",
      "[REPO_MAP]",
      this.repoDigest.render(),
      "",
      "[SHARED_BRIEF]",
      this.sharedBrief,
      "",
      PREFIX_SEPARATOR.trim(),
    ];
    this.built = parts.join("\n") + "\n";
    return this.built;
  }

  prefixHash(): string {
    return sha8(this.build());
  }

  buildWorkerPrompt(volatileTail: string): string {
    return this.build() + volatileTail.trim() + "\n";
  }

  estimateCacheSaving(noncachedInput: number, prefixLen = 4000): number {
    if (noncachedInput <= 0) return 0;
    return Math.max(0, Math.min(1, prefixLen / Math.max(noncachedInput, 1)));
  }
}

// ---------- Tool-output trimming (core 2) ----------
export interface TrimStats {
  orig_chars: number;
  trimmed_chars: number;
  saved_chars: number;
  saved_pct: number;
  kept_lines: number;
  mode: string;
  error_lines?: number;
  truncated: boolean;
}

export class ToolOutputTrimmer {
  maxChars: number;
  maxLines: number;
  maxMatches: number;
  constructor(opts: { maxChars?: number; maxLines?: number; maxMatches?: number } = {}) {
    this.maxChars = opts.maxChars ?? 4000;
    this.maxLines = opts.maxLines ?? 80;
    this.maxMatches = opts.maxMatches ?? 10;
  }

  trim(toolName: string, raw: unknown): { body: string; stats: TrimStats } {
    const text = raw === null || raw === undefined ? "" : String(raw);
    const origChars = text.length;
    const lines = text.split(/\r?\n/);
    // dedup identical consecutive lines
    const deduped: string[] = [];
    let prev: string | null = null;
    for (const ln of lines) {
      if (ln === prev) continue;
      deduped.push(ln);
      prev = ln;
    }
    const errorSpans: string[] = [];
    for (const ln of deduped) {
      const low = ln.toLowerCase();
      if (
        low.includes("error") ||
        low.includes("exception") ||
        low.includes("fail") ||
        low.includes("traceback") ||
        low.includes("panic") ||
        /^\s*at\s+.+:\d+/.test(ln)
      ) {
        errorSpans.push(ln);
      }
    }

    let body: string;
    let keptLines: number;
    let mode: string;
    let errorLines: number | undefined;

    if (["grep", "search", "vault_search", "workspace_search"].includes(toolName)) {
      const kept = deduped.slice(0, this.maxMatches);
      body = kept.join("\n");
      mode = "search-topn";
      keptLines = kept.length;
    } else if (["git_diff", "diff"].includes(toolName)) {
      const kept = deduped.slice(0, this.maxLines);
      body = kept.join("\n");
      mode = "diff-lines";
      keptLines = kept.length;
    } else if (["run", "test", "build", "compiler", "log"].includes(toolName)) {
      if (errorSpans.length) body = errorSpans.slice(0, this.maxLines).join("\n");
      else body = deduped.slice(0, this.maxLines).join("\n");
      mode = "log-errors-first";
      errorLines = errorSpans.length;
      keptLines = body ? body.split("\n").length : 0;
    } else {
      const kept = deduped.slice(0, this.maxLines);
      body = kept.join("\n");
      mode = "generic-lines";
      keptLines = kept.length;
    }

    let truncated = false;
    if (body.length > this.maxChars) {
      body = body.slice(0, this.maxChars) + "\n... [truncated]";
      truncated = true;
    }
    const savedChars = Math.max(0, origChars - body.length);
    const stats: TrimStats = {
      orig_chars: origChars,
      trimmed_chars: body.length,
      saved_chars: savedChars,
      saved_pct: origChars ? Math.round((savedChars / origChars) * 1000) / 10 : 0,
      kept_lines: keptLines,
      mode,
      truncated,
    };
    if (errorLines !== undefined) stats.error_lines = errorLines;
    return { body, stats };
  }
}

// ---------- Bonsai pre-compression (core 3) ----------
export interface BonsaiResult {
  text: string;
  via_bonsai: boolean;
  saved_chars: number;
  elapsed_ms: number;
}

export class BonsaiCompressor {
  fast: string;
  primary: string;
  timeoutMs: number;
  constructor(opts: { fast?: string; primary?: string; timeoutMs?: number } = {}) {
    this.fast = opts.fast ?? "http://127.0.0.1:8090";
    this.primary = opts.primary ?? "http://127.0.0.1:8080";
    this.timeoutMs = opts.timeoutMs ?? 2000;
  }

  private localFallback(text: string): string {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const errors = lines.filter((l) => {
      const low = l.toLowerCase();
      return low.includes("error") || low.includes("fail") || low.includes("exception") || low.includes("panic");
    });
    const head = lines.slice(0, 10);
    const tail = lines.length > 15 ? lines.slice(-5) : [];
    const picked: string[] = [];
    for (const seq of [errors.slice(0, 20), head, tail]) {
      for (const l of seq) if (!picked.includes(l)) picked.push(l);
    }
    return (picked.slice(0, 30).join("\n").trim() || text.slice(0, 500)).trim();
  }

  private async tryBonsai(prompt: string): Promise<string | null> {
    for (const base of [this.fast, this.primary]) {
      try {
        const ctrl = new AbortController();
        const id = setTimeout(() => ctrl.abort(), this.timeoutMs);
        const resp = await fetch(`${base}/v1/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            model: base.includes("8090") ? "bonsai-fast" : "bonsai-27b",
            messages: [{ role: "user", content: prompt }],
            max_tokens: 800,
            temperature: 0.2,
          }),
        });
        clearTimeout(id);
        if (!resp.ok) continue;
        const body: unknown = await resp.json();
        const txt = (body as { choices?: { message?: { content?: string } }[] })?.choices?.[0]?.message?.content;
        if (typeof txt === "string" && txt) return txt;
      } catch {
        continue;
      }
    }
    return null;
  }

  async compress(toolName: string, raw: unknown, maxOut = 1200): Promise<BonsaiResult> {
    const started = Date.now();
    const text = raw === null || raw === undefined ? "" : String(raw);
    const prompt =
      `Compress this tool output to essentials only: errors, stack frames, file:line, ` +
      `symbols. Max ${maxOut} chars. Tool=${toolName}\n\n---\n${text.slice(0, 20000)}\n---`;
    const remote = await this.tryBonsai(prompt);
    let out: string;
    let via = false;
    if (remote) {
      via = true;
      out = remote.slice(0, maxOut);
    } else {
      via = false;
      out = this.localFallback(text).slice(0, maxOut);
    }
    const elapsed = Date.now() - started;
    return { text: out, via_bonsai: via, saved_chars: Math.max(0, text.length - out.length), elapsed_ms: elapsed };
  }

  compressSyncFallback(_toolName: string, raw: unknown, maxOut = 1200): BonsaiResult {
    const text = raw === null || raw === undefined ? "" : String(raw);
    const out = this.localFallback(text).slice(0, maxOut);
    return { text: out, via_bonsai: false, saved_chars: Math.max(0, text.length - out.length), elapsed_ms: 0 };
  }
}

export function demo(): void {
  const prefix = new DeterministicPrefix({
    systemPrompt: "You are Velum agent. Follow repo traps.",
    toolSchemas: new ToolSchemas([{ name: "inspect_file" }]),
    repoDigest: new RepoDigest({ summary: "src/ 42 files", fileCount: 42 }),
    sharedBrief: "Task: token cost audit. Return <200 words.",
  });
  const w1 = prefix.buildWorkerPrompt("Worker: Cache Analyst\nDo: cache math");
  const w2 = prefix.buildWorkerPrompt("Worker: Cost Analyst\nDo: estimate savings");
  const identical = w1.split(PREFIX_SEPARATOR)[0] === w2.split(PREFIX_SEPARATOR)[0];
  // Console output is intentional for `node -e` smoke usage.
  // eslint-disable-next-line no-console
  console.log("prefix hash:", prefix.prefixHash(), "identical:", identical);
}

// ---------- FULL (8 next features) ----------

export interface TurnLog {
  turn_id: number;
  prefix_hash: string;
  total_input: number;
  cache_read: number;
  cache_write: number;
  hit_rate: number;
  bust_block: string | null;
}

export class CacheObservability {
  logs: TurnLog[] = [];
  private lastHash = "";
  private lastBlocks: Record<string, string> = {};
  log(prefixHash: string, blocks: Record<string, string>, totalInput: number, cacheRead: number, cacheWrite = 0): TurnLog {
    let bust: string | null = null;
    if (this.lastHash && prefixHash !== this.lastHash) {
      for (const k of Object.keys(blocks)) {
        if (blocks[k] !== this.lastBlocks[k]) {
          bust = k;
          break;
        }
      }
      if (bust === null) bust = "unknown";
    }
    const hit = totalInput ? cacheRead / totalInput : 0;
    const row: TurnLog = {
      turn_id: this.logs.length + 1,
      prefix_hash: prefixHash,
      total_input: totalInput,
      cache_read: cacheRead,
      cache_write: cacheWrite,
      hit_rate: Math.round(hit * 10000) / 10000,
      bust_block: bust,
    };
    this.logs.push(row);
    this.lastHash = prefixHash;
    this.lastBlocks = { ...blocks };
    return row;
  }
  summary(): Record<string, unknown> {
    if (!this.logs.length) return { turns: 0 };
    const avg = this.logs.reduce((a, r) => a + r.hit_rate, 0) / this.logs.length;
    const busts = this.logs.filter((r) => r.bust_block).length;
    return { turns: this.logs.length, avg_hit_rate: Math.round(avg * 10000) / 10000, bust_count: busts, logs: this.logs };
  }
}

export class ContextDeduper {
  threshold: number;
  seen: string[] = [];
  constructor(simThreshold = 0.92) {
    this.threshold = simThreshold;
  }
  private similarity(a: string, b: string): number {
    // Cheap token-overlap similarity, sufficient for near-duplicate detection.
    const sa = new Set(a.toLowerCase().split(/\s+/));
    const sb = new Set(b.toLowerCase().split(/\s+/));
    if (!sa.size && !sb.size) return 1;
    const inter = [...sa].filter((x) => sb.has(x)).length;
    const union = new Set([...sa, ...sb]).size;
    return union ? inter / union : 0;
  }
  dedup(texts: string[]): { kept: string[]; savedTokens: number; savedPct: number } {
    const kept: string[] = [];
    let saved = 0;
    for (const t of texts) {
      const norm = t.trim();
      if (kept.some((k) => k.trim() === norm)) {
        saved += tokensEstimate(t);
        continue;
      }
      let isDup = false;
      for (const k of kept) {
        if (this.similarity(t.slice(0, 500), k.slice(0, 500)) > this.threshold) {
          isDup = true;
          saved += tokensEstimate(t);
          break;
        }
      }
      if (!isDup) {
        kept.push(t);
        this.seen.push(t);
      }
    }
    const total = texts.reduce((a, x) => a + tokensEstimate(x), 0);
    return { kept, savedTokens: saved, savedPct: total ? saved / total : 0 };
  }
}

export interface RouteDecision {
  tier: 0 | 1 | 2;
  reason: string;
  model: string;
}

export class ClassifierRouter {
  cheap: string;
  frontier: string;
  constructor(cheapModel = "bonsai-fast", frontierModel = "muse") {
    this.cheap = cheapModel;
    this.frontier = frontierModel;
  }
  classify(task: string, diffLines = 0, files = 1, retry = 0): RouteDecision {
    const low = task.toLowerCase();
    if (
      (low.includes("format") || low.includes("lint fix") || low.includes("grep") || low.includes("exact replace")) &&
      diffLines < 20
    ) {
      return { tier: 0, reason: "deterministic-mechanical", model: "none" };
    }
    if (
      files <= 2 &&
      diffLines < 150 &&
      retry === 0 &&
      !low.includes("architecture") &&
      !low.includes("concurrency") &&
      !low.includes("security review")
    ) {
      return { tier: 1, reason: "fast-cheap", model: this.cheap };
    }
    if (retry >= 1) return { tier: 2, reason: `escalate-retry-${retry}`, model: this.frontier };
    return { tier: 2, reason: "frontier-complex", model: this.frontier };
  }
}

export interface IncrementalFile {
  path: string;
  content: string;
  version: number;
  lastSync: number;
}

export class IncrementalContextStore {
  window: number;
  files = new Map<string, IncrementalFile>();
  constructor(window = 30) {
    this.window = window;
  }
  update(path: string, newContent: string): { mode: string; sent_chars: number; saved_pct: number; changed_lines?: number } {
    const old = this.files.get(path);
    if (!old) {
      this.files.set(path, { path, content: newContent, version: 1, lastSync: Date.now() });
      return { mode: "full", sent_chars: newContent.length, saved_pct: 0 };
    }
    const oldLines = old.content.split(/\r?\n/);
    const newLines = newContent.split(/\r?\n/);
    const oldSet = new Set(oldLines);
    // Changed = lines present in new but not in old (order-insensitive proxy for LCS hunks)
    const changed: string[] = [];
    for (const l of newLines) if (!oldSet.has(l)) changed.push(l);
    // If same multiset but reordered, fall back to naive diff count
    if (changed.length === 0 && oldLines.join("\n") !== newLines.join("\n")) {
      for (let i = 0; i < Math.max(oldLines.length, newLines.length); i++) {
        if (oldLines[i] !== newLines[i] && newLines[i] !== undefined) changed.push(newLines[i]);
      }
    }
    const payload = changed.length ? changed.slice(0, this.window * 2).join("\n") : "";
    const saved = Math.max(0, newContent.length - payload.length);
    old.content = newContent;
    old.version += 1;
    old.lastSync = Date.now();
    return {
      mode: "incremental",
      sent_chars: payload.length,
      saved_pct: Math.round((saved / Math.max(1, newContent.length)) * 1000) / 10,
      changed_lines: changed.length,
    };
  }
}

export interface TTLWindow {
  name: string;
  ttl_sec: number;
  last_touch: number;
  pending: string[];
}

export class TTLManager {
  ttl: number;
  margin: number;
  w: TTLWindow;
  constructor(ttlSec = 300, safetyMargin = 30) {
    this.ttl = ttlSec;
    this.margin = safetyMargin;
    this.w = { name: "main", ttl_sec: ttlSec, last_touch: Date.now(), pending: [] };
  }
  shouldFlush(now = Date.now()): boolean {
    return now - this.w.last_touch > this.ttl * 1000 - this.margin * 1000;
  }
  queue(item: string): void {
    this.w.pending.push(item);
  }
  flush(): string[] {
    const out = [...this.w.pending];
    this.w.pending = [];
    this.w.last_touch = Date.now();
    return out;
  }
  shouldKeepalive(activeWork: boolean): boolean {
    return activeWork && this.shouldFlush();
  }
}

export class Blackboard {
  state = new Map<string, { value: string; ver: number }>();
  maxTok: number;
  constructor(maxTokensPerKey = 400) {
    this.maxTok = maxTokensPerKey;
  }
  set(key: string, value: string): void {
    const capped = value.slice(0, this.maxTok * 4);
    const ver = (this.state.get(key)?.ver ?? 0) + 1;
    this.state.set(key, { value: capped, ver });
  }
  get(key: string, defaultValue = ""): string {
    return this.state.get(key)?.value ?? defaultValue;
  }
  sliceFor(keys: string[]): string {
    return keys.map((k) => {
      const entry = this.state.get(k);
      return `${k}@v${entry?.ver ?? 0}: ${entry?.value ?? ""}`;
    }).join("\n");
  }
  snapshot(): Record<string, { v: string; ver: number }> {
    const out: Record<string, { v: string; ver: number }> = {};
    for (const [k, entry] of this.state) out[k] = { v: entry.value, ver: entry.ver };
    return out;
  }
}

export class SemanticCache {
  store = new Map<string, { answer: string; ts: number; scope: string }>();
  ttl: number;
  constructor(ttlSec = 3600) {
    this.ttl = ttlSec;
  }
  private key(prompt: string, scope: string): string {
    const norm = prompt.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
    return fnvHash(`${scope}:${norm}`, 12);
  }
  get(prompt: string, scope = "repo"): string | null {
    const k = this.key(prompt, scope);
    const entry = this.store.get(k);
    if (!entry) return null;
    if (entry.scope !== scope || Date.now() / 1000 - entry.ts > this.ttl) return null;
    return entry.answer;
  }
  put(prompt: string, answer: string, scope = "repo"): void {
    this.store.set(this.key(prompt, scope), { answer, ts: Date.now() / 1000, scope });
  }
}

export interface ToolCall {
  kind?: string;
  readonly?: boolean;
  [key: string]: unknown;
}

export class ToolBatcher {
  maxBatch: number;
  constructor(maxBatch = 5) {
    this.maxBatch = maxBatch;
  }
  batch(calls: ToolCall[]): ToolCall[] {
    const out: ToolCall[] = [];
    let buf: ToolCall[] = [];
    for (const c of calls) {
      if (c.readonly && buf.length < this.maxBatch && c.kind === "search") {
        buf.push(c);
      } else {
        if (buf.length) {
          out.push({ kind: "batch", calls: buf, count: buf.length });
          buf = [];
        }
        out.push(c);
      }
    }
    if (buf.length) out.push({ kind: "batch", calls: buf, count: buf.length });
    return out;
  }
}

export class PromptCodec {
  map: Record<string, string>;
  constructor(mapping?: Record<string, string>) {
    this.map = mapping ?? {
      inspect_file: "f()",
      workspace_search: "s()",
      vault_search: "v()",
      git_diff: "d()",
    };
  }
  compress(text: string): { compressed: string; savedChars: number } {
    let out = text;
    for (const [long, short] of Object.entries(this.map)) out = out.split(long).join(short);
    return { compressed: out, savedChars: text.length - out.length };
  }
  decompress(text: string): string {
    let out = text;
    for (const [long, short] of Object.entries(this.map)) out = out.split(short).join(long);
    return out;
  }
}

export class FullOptimizer {
  obs = new CacheObservability();
  dedup = new ContextDeduper();
  router = new ClassifierRouter();
  inc = new IncrementalContextStore();
  ttl: TTLManager;
  bb = new Blackboard();
  sem = new SemanticCache();
  batch = new ToolBatcher();
  codec = new PromptCodec();

  constructor(opts: { ttlSec?: number } = {}) {
    this.ttl = new TTLManager(opts.ttlSec ?? 300);
  }

  buildPrompt(prefixParts: Record<string, string>, tail: string): string {
    const order = ["system", "tools", "repo", "brief"];
    const head = order
      .filter((k) => k in prefixParts)
      .map((k) => `[${k.toUpperCase()}]\n${prefixParts[k]}`)
      .join("\n");
    return head + "\n---\n" + tail;
  }

  recordTurn(prefixHash: string, blocks: Record<string, string>, total: number, read: number) {
    return this.obs.log(prefixHash, blocks, total, read);
  }

  fullReport(): Record<string, unknown> {
    return {
      observability: this.obs.summary(),
      blackboard: this.bb.snapshot(),
      semantic_entries: this.sem.store.size,
    };
  }
}
