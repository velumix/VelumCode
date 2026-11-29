"""Tests for all 8 improvements."""
from optimizer_full import (
    Blackboard, CacheObservability, ContextDeduper, FullOptimizer,
    IncrementalContextStore, PromptCodec, SemanticCache, ToolBatcher, TTLManager, ClassifierRouter,
)

def t_obs():
    o = CacheObservability()
    o.log("h1", {"system":"a","tools":"b"}, 1000, 900)
    r = o.log("h2", {"system":"a","tools":"CHANGED"}, 1000, 200)
    assert r.bust_block == "tools"
    assert o.summary()["turns"] == 2
    print("PASS obs")

def t_dedup():
    d = ContextDeduper()
    kept, saved, pct = d.dedup(["hello", "hello", "world"])
    assert kept == ["hello", "world"] and saved > 0
    print("PASS dedup")

def t_router():
    r = ClassifierRouter()
    assert r.classify("format this file", 5).tier == 0
    assert r.classify("fix bug in auth", 50, 1).tier == 1
    assert r.classify("architecture review", 500, 5).tier == 2
    print("PASS router")

def t_incremental():
    s = IncrementalContextStore(window=10)
    s.update("a.py", "l1\nl2\nl3\n" * 100)
    res = s.update("a.py", "l1\nl2\nCHANGED\n" + "l3\n" * 100)
    assert res["mode"] == "incremental" and res["saved_pct"] > 50
    print("PASS incremental", res)

def t_ttl():
    m = TTLManager(ttl_sec=2, safety_margin=1)
    m.queue("a"); m.queue("b")
    assert m.flush() == ["a","b"] and m.w.pending == []
    print("PASS ttl")

def t_blackboard():
    b = Blackboard()
    b.set("decisions", "use vite")
    assert "vite" in b.get("decisions")
    assert "decisions@v1" in b.slice_for(["decisions"])
    print("PASS blackboard")

def t_semantic():
    c = SemanticCache(ttl_sec=3600)
    assert c.get("what is X?") is None
    c.put("what is X?", "X is Y", "repo")
    assert c.get("What  is  X?") == "X is Y"
    assert c.get("what is X?", "other") is None
    print("PASS semantic")

def t_batch_codec():
    b = ToolBatcher(max_batch=3)
    calls = [{"kind":"search","readonly":True,"q":str(i)} for i in range(5)]
    out = b.batch(calls)
    assert out[0]["kind"] == "batch"
    codec = PromptCodec()
    txt = "call inspect_file and workspace_search"
    comp, saved = codec.compress(txt)
    assert saved > 0 and "inspect_file" not in comp
    assert codec.decompress(comp) != comp
    print("PASS batch_codec")

def t_facade():
    o = FullOptimizer()
    p = o.build_prompt({"system":"s","tools":"t","repo":"r","brief":"b"}, "tail")
    assert "[SYSTEM]" in p and "tail" in p
    print("PASS facade")

if __name__ == "__main__":
    t_obs(); t_dedup(); t_router(); t_incremental(); t_ttl()
    t_blackboard(); t_semantic(); t_batch_codec(); t_facade()
    print("ALL 8+1 TESTS PASS")
