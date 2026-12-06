import { test } from "node:test";
import assert from "node:assert/strict";
import { nextDashboardTabRequest, readChatMode } from "../../src/components/chatMode.ts";

test("readChatMode accepts the three known modes", () => {
  assert.equal(readChatMode("stream"), "stream");
  assert.equal(readChatMode("split"), "split");
  assert.equal(readChatMode("dashboard"), "dashboard");
});

test("readChatMode falls back to stream for missing or unknown values", () => {
  assert.equal(readChatMode(null), "stream");
  assert.equal(readChatMode(""), "stream");
  assert.equal(readChatMode("grid"), "stream");
});

test("nextDashboardTabRequest starts at sequence one and increments", () => {
  const first = nextDashboardTabRequest(null, "diff");
  assert.deepEqual(first, { tab: "diff", seq: 1 });
  const second = nextDashboardTabRequest(first, "activity");
  assert.deepEqual(second, { tab: "activity", seq: 2 });
});
