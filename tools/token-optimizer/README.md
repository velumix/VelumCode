# Velum Token Optimizer Prototype

Implements biggest-ROI combo: deterministic prefix + Bonsai pre-compression + tool-output trimming.

## Files
- `velum_optimizer.py` — core module (stdlib-only, offline fallback)
- `test_optimizer.py` — 5 unit tests
- `demo.py` — wrapper (alias for `python -m velum_optimizer`)

## Usage

```python
from velum_optimizer import DeterministicPrefix, ToolSchemas, RepoDigest, ToolOutputTrimmer, BonsaiCompressor

prefix = DeterministicPrefix(
    system_prompt="You are Velum agent",
    tool_schemas=ToolSchemas(tools=[{"name":"inspect_file"}]),
    repo_digest=RepoDigest(summary="src/ 42 files", file_count=42),
    shared_brief="Task: audit tokens",
)
# All swarm workers share identical head -> provider KV-cache hit
p1 = prefix.build_worker_prompt("Worker: cache\nDo: math")
p2 = prefix.build_worker_prompt("Worker: cost\nDo: estimate")

trimmer = ToolOutputTrimmer(max_chars=4000)
body, stats = trimmer.trim("run", raw_output)  # errors-first, deduped

comp = BonsaiCompressor().compress("run", raw_output)  # local, 0 cloud tokens
# via_bonsai=False means fallback extractive summary — still saves tokens
```

## Run
```
python test_optimizer.py
python -m velum_optimizer
```

## Integrate with Velum swarm
1. Build ONE `DeterministicPrefix` in coordinator.
2. Prefix-warmer: send lightweight call with prefix alone to populate cache.
3. Wave dispatch: all `run_swarm` workers receive same `prefix.build() + tail`, volatile fields (worker ID, timestamp) strictly in tail.
4. Wrap every tool result: `trimmer.trim()` then `bonsai.compress()` before cloud ingestion.

Expected: 90%+ cached-input on waves (vs 49% baseline), 30-60% input cut from pre-compression.
