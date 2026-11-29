"""Tests for Velum token optimizer prototype."""
import sys
from velum_optimizer import (
    BonsaiCompressor, DeterministicPrefix, PREFIX_SEPARATOR,
    RepoDigest, ToolOutputTrimmer, ToolSchemas,
)

def test_prefix_identical():
    p = DeterministicPrefix("sys", ToolSchemas([{"name":"b"},{"name":"a"}]),
                            RepoDigest("x", 3), "brief")
    a = p.build_worker_prompt("worker1 tail")
    b = p.build_worker_prompt("worker2 tail")
    assert a.split(PREFIX_SEPARATOR)[0] == b.split(PREFIX_SEPARATOR)[0]
    print("PASS test_prefix_identical")

def test_trimmer_saves():
    t = ToolOutputTrimmer(max_lines=20)
    raw = "error boom\n" * 300
    body, stats = t.trim("run", raw)
    assert stats["saved_chars"] > 0
    assert "error boom" in body
    print("PASS test_trimmer_saves", stats)

def test_trimmer_dedup():
    t = ToolOutputTrimmer()
    body, _ = t.trim("generic", "a\na\na\nb\nb")
    assert body.count("\na\n") == 0 or body == "a\nb"
    print("PASS test_trimmer_dedup")

def test_bonsai_fallback_when_offline():
    c = BonsaiCompressor(timeout_sec=2)
    r = c.compress("run", "error x\n" * 200)
    assert r.saved_chars > 0
    assert r.text  # non-empty
    print(f"PASS test_bonsai_fallback_when_offline via={r.via_bonsai}")

def test_worker_wave_cache_saving():
    p = DeterministicPrefix("sys", ToolSchemas([]), RepoDigest("", 0), "brief")
    total = 12000
    saving = p.estimate_cache_saving(total, prefix_len=4000)
    assert 0.3 < saving < 0.4
    print(f"PASS test_worker_wave saving={saving:.2%}")

if __name__ == "__main__":
    test_prefix_identical()
    test_trimmer_saves()
    test_trimmer_dedup()
    test_bonsai_fallback_when_offline()
    test_worker_wave_cache_saving()
    print("ALL TESTS PASS")
