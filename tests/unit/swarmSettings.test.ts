import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SWARM_TARGETS, parseSwarmTargets, readSwarmEnabled } from "../../src/components/swarmSettings.ts";

test("readSwarmEnabled only treats the stored 1 as enabled", () => {
  assert.equal(readSwarmEnabled("1"), true);
  assert.equal(readSwarmEnabled("0"), false);
  assert.equal(readSwarmEnabled(null), false);
});

test("parseSwarmTargets reads a stored string array", () => {
  assert.deepEqual(parseSwarmTargets('["codex","claude"]'), ["codex", "claude"]);
  assert.deepEqual(parseSwarmTargets("[]"), []);
});

test("parseSwarmTargets falls back to the default roster for bad data", () => {
  assert.deepEqual(parseSwarmTargets(null), DEFAULT_SWARM_TARGETS);
  assert.deepEqual(parseSwarmTargets("not json"), DEFAULT_SWARM_TARGETS);
  assert.deepEqual(parseSwarmTargets('{"a":1}'), DEFAULT_SWARM_TARGETS);
  assert.deepEqual(parseSwarmTargets("[1,2]"), DEFAULT_SWARM_TARGETS);
});

test("the default roster is returned as a fresh copy", () => {
  const first = parseSwarmTargets(null);
  first.push("mutated");
  assert.deepEqual(parseSwarmTargets(null), DEFAULT_SWARM_TARGETS);
});
