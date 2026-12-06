import { test } from "node:test";
import assert from "node:assert/strict";
import { runLabel, runMinutes, tokenLabel } from "../../src/components/botsFormat.ts";

test("runMinutes measures a finished run and clamps at zero", () => {
  assert.equal(runMinutes({ started_at: 100, finished_at: 400 }), 5);
  assert.equal(runMinutes({ started_at: 400, finished_at: 100 }), 0);
});

test("runMinutes uses the injected clock for a running run", () => {
  assert.equal(runMinutes({ started_at: 0, finished_at: null }, 600), 10);
});

test("runLabel shows sub-minute runs and rounds the rest", () => {
  assert.equal(runLabel({ started_at: 0, finished_at: 20, max_minutes: 30 }), "<1m of 30m");
  assert.equal(runLabel({ started_at: 0, finished_at: 150, max_minutes: 30 }), "3m of 30m");
});

test("tokenLabel joins whichever counters are present", () => {
  assert.equal(tokenLabel({ input_tokens: 1200, output_tokens: 340 }), "1,200 in · 340 out");
  assert.equal(tokenLabel({ input_tokens: 1200 }), "1,200 in");
  assert.equal(tokenLabel({ output_tokens: 0 }), "0 out");
  assert.equal(tokenLabel({}), "");
  assert.equal(tokenLabel({ input_tokens: null, output_tokens: null }), "");
});
