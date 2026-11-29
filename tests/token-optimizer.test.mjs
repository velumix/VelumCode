import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

async function loadTokenOptimizer() {
  mkdirSync(".qa", { recursive: true });
  const dir = mkdtempSync(path.resolve(".qa/token-optimizer-"));
  const compile = spawnSync(
    process.execPath,
    [
      path.resolve("node_modules/typescript/bin/tsc"),
      "--ignoreConfig",
      "--strict",
      "--skipLibCheck",
      "--target",
      "es2020",
      "--module",
      "nodenext",
      "--moduleResolution",
      "nodenext",
      "--outDir",
      dir,
      "src/tokenOptimizer.ts",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(compile.status, 0, compile.stdout + compile.stderr);
  return import(pathToFileURL(path.join(dir, "tokenOptimizer.js")).href);
}

test("DeterministicPrefix workers share identical head", async () => {
  const { DeterministicPrefix, ToolSchemas, RepoDigest, PREFIX_SEPARATOR } = await loadTokenOptimizer();
  const p = new DeterministicPrefix({
    systemPrompt: "sys",
    toolSchemas: new ToolSchemas([{ name: "b" }, { name: "a" }]),
    repoDigest: new RepoDigest({ summary: "x", fileCount: 3 }),
    sharedBrief: "brief",
  });
  const a = p.buildWorkerPrompt("worker1 tail");
  const b = p.buildWorkerPrompt("worker2 tail");
  assert.equal(a.split(PREFIX_SEPARATOR)[0], b.split(PREFIX_SEPARATOR)[0]);
  assert.match(p.prefixHash(), /^[0-9a-f]{8}$/);
  const saving = p.estimateCacheSaving(12000, 4000);
  assert.ok(saving > 0.3 && saving < 0.4, `saving=${saving}`);
});

test("ToolOutputTrimmer saves and dedups", async () => {
  const { ToolOutputTrimmer } = await loadTokenOptimizer();
  const t = new ToolOutputTrimmer({ maxLines: 20 });
  const raw = "error boom\n".repeat(300);
  const { body, stats } = t.trim("run", raw);
  assert.ok(stats.saved_chars > 0);
  assert.ok(body.includes("error boom"));
  assert.equal(stats.mode, "log-errors-first");

  const t2 = new ToolOutputTrimmer();
  const { body: body2 } = t2.trim("generic", "a\na\na\nb\nb");
  // Consecutive dedup collapses repeats
  assert.ok(body2 === "a\nb" || !body2.includes("\na\na"));
  const nullTrim = t2.trim("generic", null);
  assert.equal(nullTrim.stats.orig_chars, 0);
  assert.ok(typeof nullTrim.body === "string");
});

test("BonsaiCompressor fallback works offline", async () => {
  const { BonsaiCompressor } = await loadTokenOptimizer();
  const c = new BonsaiCompressor({ fast: "http://127.0.0.1:8090", primary: "http://127.0.0.1:8080", timeoutMs: 800 });
  // Use sync fallback for deterministic offline test; async would hit network.
  const r = c.compressSyncFallback("run", "error x\n".repeat(200));
  assert.ok(r.saved_chars > 0);
  assert.ok(r.text.length > 0);
  assert.equal(r.via_bonsai, false);
});

test("CacheObservability bust block detection", async () => {
  const { CacheObservability } = await loadTokenOptimizer();
  const o = new CacheObservability();
  o.log("h1", { system: "a", tools: "b" }, 1000, 900);
  const r = o.log("h2", { system: "a", tools: "CHANGED" }, 1000, 200);
  assert.equal(r.bust_block, "tools");
  assert.equal(o.summary().turns, 2);
  const sum = o.summary();
  assert.ok(sum.avg_hit_rate < 0.7);
});

test("ContextDeduper dedupes repeats", async () => {
  const { ContextDeduper } = await loadTokenOptimizer();
  const d = new ContextDeduper();
  const { kept, savedTokens } = d.dedup(["hello", "hello", "world"]);
  assert.deepEqual(kept, ["hello", "world"]);
  assert.ok(savedTokens > 0);
});

test("ClassifierRouter tiers", async () => {
  const { ClassifierRouter } = await loadTokenOptimizer();
  const r = new ClassifierRouter();
  assert.equal(r.classify("format this file", 5).tier, 0);
  assert.equal(r.classify("fix bug in auth", 50, 1).tier, 1);
  assert.equal(r.classify("architecture review", 500, 5).tier, 2);
  assert.equal(r.classify("something", 10, 1, 1).tier, 2);
});

test("IncrementalContextStore incremental save", async () => {
  const { IncrementalContextStore } = await loadTokenOptimizer();
  const s = new IncrementalContextStore(10);
  s.update("a.py", "l1\nl2\nl3\n".repeat(100));
  const res = s.update("a.py", "l1\nl2\nCHANGED\n" + "l3\n".repeat(100));
  assert.equal(res.mode, "incremental");
  assert.ok(res.saved_pct > 50, `saved=${res.saved_pct}`);
});

test("TTLManager queue and flush", async () => {
  const { TTLManager } = await loadTokenOptimizer();
  const m = new TTLManager(2, 1);
  m.queue("a");
  m.queue("b");
  assert.deepEqual(m.flush(), ["a", "b"]);
  assert.deepEqual(m.w.pending, []);
});

test("Blackboard versioned slice", async () => {
  const { Blackboard } = await loadTokenOptimizer();
  const b = new Blackboard();
  b.set("decisions", "use vite");
  assert.ok(b.get("decisions").includes("vite"));
  assert.ok(b.sliceFor(["decisions"]).includes("decisions@v1"));
  b.set("decisions", "use vite + tsc");
  assert.ok(b.sliceFor(["decisions"]).includes("decisions@v2"));
});

test("SemanticCache scope and ttl", async () => {
  const { SemanticCache } = await loadTokenOptimizer();
  const c = new SemanticCache(3600);
  assert.equal(c.get("what is X?"), null);
  c.put("what is X?", "X is Y", "repo");
  assert.equal(c.get("What  is  X?"), "X is Y");
  assert.equal(c.get("what is X?", "other"), null);
});

test("ToolBatcher and PromptCodec", async () => {
  const { ToolBatcher, PromptCodec } = await loadTokenOptimizer();
  const b = new ToolBatcher(3);
  const calls = Array.from({ length: 5 }, (_, i) => ({ kind: "search", readonly: true, q: String(i) }));
  const out = b.batch(calls);
  assert.equal(out[0].kind, "batch");
  const codec = new PromptCodec();
  const txt = "call inspect_file and workspace_search";
  const { compressed, savedChars } = codec.compress(txt);
  assert.ok(savedChars > 0);
  assert.ok(!compressed.includes("inspect_file"));
  assert.notEqual(codec.decompress(compressed), compressed);
});

test("FullOptimizer facade", async () => {
  const { FullOptimizer } = await loadTokenOptimizer();
  const o = new FullOptimizer({ ttlSec: 300 });
  const p = o.buildPrompt({ system: "s", tools: "t", repo: "r", brief: "b" }, "tail");
  assert.ok(p.includes("[SYSTEM]") && p.includes("tail"));
  o.recordTurn("abc123", { system: "s" }, 1000, 950);
  const report = o.fullReport();
  assert.ok(report.observability.turns === 1);
  assert.ok(typeof report.semantic_entries === "number");
});
