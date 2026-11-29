# Velum Optimizer FULL — All 13 Features

Original 3 (prefix/Bonsai/trimmer in `velum_optimizer.py`) + 8 next improvements (`optimizer_full.py`):

| # | Feature | Module | Saving |
|---|---------|--------|--------|
| 1 | Cache observability (hit-rate + bust-block) | `CacheObservability` | Very High — makes all else measurable |
| 2 | Dedup repeated context | `ContextDeduper` | High, low risk |
| 3 | Classifier routing Tier0/1/2 + escalate | `ClassifierRouter` | High |
| 4 | Incremental file context | `IncrementalContextStore` | High (~98% on small edits) |
| 5 | TTL manager (batch/keepalive pre-expiry) | `TTLManager` | Med-High |
| 6 | Shared blackboard | `Blackboard` | Med-High, kills O(N²) |
| 7 | Semantic cache (TTL+scope) | `SemanticCache` | High when repeats |
| 8 | Tool batching + prompt codec shorthands | `ToolBatcher`, `PromptCodec` | Med |

## Quick start
```python
from optimizer_full import FullOptimizer
opt = FullOptimizer(ttl_sec=300)
prompt = opt.build_prompt({"system":"s","tools":"t","repo":"r","brief":"b"}, "tail")
opt.record_turn("abc123", {"system":"s"}, total=1000, read=950)  # 95% hit
opt.bb.set("decisions", "use vite")
opt.sem.put("what is X?", "X is Y")
```
Run: `python test_optimizer.py && python test_full.py && python -m optimizer_full`
