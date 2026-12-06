import { test } from "node:test";
import assert from "node:assert/strict";
import { limitLabel, mergeUsage, parseRateLimits, tokenRate } from "../../src/usage.ts";
import {
  applyInteractionEvent,
  emptyInteractions,
  mergeInteractionResponse,
  type InteractionSnapshot,
} from "../../src/interactions.ts";

test("mergeUsage accepts a measured context and normalizes capacity", () => {
  const merged = mergeUsage({}, {
    context: { used_tokens: 1200, window_tokens: 0, measured_at: 99, estimated: true },
  });
  assert.deepEqual(merged.context, { used_tokens: 1200, window_tokens: null, measured_at: 99, estimated: true });
});

test("mergeUsage ignores malformed context but keeps the previous one", () => {
  const previous = { context: { used_tokens: 5, window_tokens: 10, measured_at: 1 } };
  const merged = mergeUsage(previous, { context: { used_tokens: -1, measured_at: "now" } });
  assert.deepEqual(merged.context, previous.context);
});

test("mergeUsage sanitizes turn counters", () => {
  const merged = mergeUsage({}, {
    turn: { input_tokens: 10, cached_input_tokens: -2, output_tokens: 3.5, reasoning_output_tokens: 1, elapsed_ms: 200 },
  });
  assert.deepEqual(merged.turn, {
    input_tokens: 10,
    cached_input_tokens: null,
    output_tokens: null,
    reasoning_output_tokens: 1,
    elapsed_ms: 200,
  });
});

test("parseRateLimits requires a status and windows and drops invalid entries", () => {
  assert.equal(parseRateLimits({}), null);
  assert.equal(parseRateLimits({ status: "ok", windows: [] }), null);
  const parsed = parseRateLimits({
    status: "allowed",
    windows: [
      { name: "five_hour", utilization: 0.5, resets_at: 10 },
      { name: 7, utilization: 0.2 },
      { name: "seven_day", utilization: -1, resets_at: 20 },
    ],
  });
  assert.deepEqual(parsed, {
    status: "allowed",
    windows: [
      { name: "five_hour", utilization: 0.5, resets_at: 10 },
      { name: "seven_day", utilization: null, resets_at: 20 },
    ],
  });
});

test("parseRateLimits caps at eight windows", () => {
  const windows = Array.from({ length: 10 }, (_, i) => ({ name: `w${i}`, utilization: 0 }));
  const parsed = parseRateLimits({ status: "ok", windows });
  assert.equal(parsed?.windows.length, 8);
});

test("limitLabel maps known windows and prettifies unknown ones", () => {
  assert.equal(limitLabel("five_hour"), "5-hour");
  assert.equal(limitLabel("seven_day_opus"), "Weekly (Opus)");
  assert.equal(limitLabel("custom_window"), "custom window");
});

test("tokenRate needs output tokens and a positive elapsed time", () => {
  const turn = { input_tokens: null, cached_input_tokens: null, output_tokens: 50, reasoning_output_tokens: null, elapsed_ms: 500 };
  assert.equal(tokenRate(turn), 100);
  assert.equal(tokenRate(turn, 0), null);
  assert.equal(tokenRate({ ...turn, output_tokens: null }), null);
});

test("mergeInteractionResponse keeps the newest revision of the same generation", () => {
  const base: InteractionSnapshot = { generation: "g1", revision: 2, active: true, requests: [] };
  const newer = { ...base, revision: 3 };
  assert.equal(mergeInteractionResponse(base, newer), newer);
  assert.equal(mergeInteractionResponse(base, { ...base, revision: 1 }), base);
  assert.equal(mergeInteractionResponse(base, { ...newer, generation: "g2" }), base);
});

test("applyInteractionEvent rejects late events from retired generations", () => {
  const seen = new Set<string>();
  const first: InteractionSnapshot = { generation: "g1", revision: 1, active: true, requests: [] };
  const sameGen = { ...first, revision: 2 };
  assert.equal(applyInteractionEvent(first, sameGen, seen), sameGen);

  const nextGen: InteractionSnapshot = { generation: "g2", revision: 0, active: true, requests: [] };
  const accepted = applyInteractionEvent(first, nextGen, seen);
  assert.equal(accepted, nextGen);
  assert.ok(seen.has("g1"));
  assert.ok(seen.has("g2"));

  const late: InteractionSnapshot = { generation: "g1", revision: 9, active: true, requests: [] };
  assert.equal(applyInteractionEvent(accepted, late, seen), accepted);
});

test("emptyInteractions starts inactive with no requests", () => {
  assert.deepEqual(emptyInteractions(), { generation: "", revision: 0, active: false, requests: [] });
});
