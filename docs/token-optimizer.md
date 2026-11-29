# Token optimizer

[Documentation](README.md) · [Usage](usage.md) · [Swarm](swarm.md)

This is a VelumCode-native TypeScript module at [`src/tokenOptimizer.ts`](../src/tokenOptimizer.ts) — the optimizer now lives **inside** this repo instead of the isolated Python prototype at `tools/token-optimizer/` (removed). It ships with `npm run build` and is covered by `npm run test:token-optimizer` / `tests/token-optimizer.test.mjs`.

## What it provides

- **Deterministic prefix** — byte-identical head (`[SYSTEM] → [TOOLS] → [REPO_MAP] → [SHARED_BRIEF]`) across all swarm workers for KV-cache hits. Volatile per-worker data must go in the tail.
- **Bonsai pre-compression** — local `127.0.0.1:8090` (`bonsai-fast`) → `127.0.0.1:8080` (`bonsai-27b`) compression before cloud ingestion; falls back to an extractive summary offline (0 cloud tokens).
- **Tool-output trimming** — errors-first, deduplicated, bounded excerpts (`maxChars` / `maxLines` / `maxMatches`).
- **FULL suite (8 features)** — cache observability with bust-block detection, context dedup, classifier routing (Tier 0/1/2), incremental file context, TTL manager, shared blackboard, semantic cache, tool batching + prompt codec, via `FullOptimizer`.

## Usage

```ts
import {
  DeterministicPrefix, ToolSchemas, RepoDigest, ToolOutputTrimmer,
  BonsaiCompressor, FullOptimizer,
} from "./tokenOptimizer";

const prefix = new DeterministicPrefix({
  systemPrompt: "You are Velum agent",
  toolSchemas: new ToolSchemas([{ name: "inspect_file" }]),
  repoDigest: new RepoDigest({ summary: "src/ 42 files", fileCount: 42 }),
  sharedBrief: "Task: audit tokens",
});
// All swarm workers share identical head → KV-cache hit
const p1 = prefix.buildWorkerPrompt("Worker: cache\nDo: math");
const p2 = prefix.buildWorkerPrompt("Worker: cost\nDo: estimate");

const trimmer = new ToolOutputTrimmer({ maxChars: 4000 });
const { body, stats } = trimmer.trim("run", rawOutput); // errors-first, deduped

const comp = await new BonsaiCompressor().compress("run", rawOutput); // local
// via_bonsai=false → extractive fallback, still saves tokens
```

### Swarm integration

1. Build **one** `DeterministicPrefix` in the coordinator (see `src/conversationUX.ts` swarm prompt).
2. Prefix-warmer: send lightweight call with prefix alone to populate cache.
3. Wave dispatch: all `run_swarm` workers receive `prefix.build() + tail`, volatile fields (worker ID, timestamp) strictly in tail.
4. Wrap every tool result: `trimmer.trim()` then `bonsai.compress()` before cloud ingestion.

Expected: 90%+ cached-input on waves (vs 49% baseline), 30-60% input cut from pre-compression.

## Tests

```bash
npm run test:token-optimizer
node --test tests/token-optimizer.test.mjs
```
