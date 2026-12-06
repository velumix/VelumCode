import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyQueue } from "../../src/messageQueue.ts";
import { attachment } from "../../src/context.ts";

test("emptyQueue returns a fresh empty queue each call", () => {
  const first = emptyQueue();
  assert.deepEqual(first, { items: [], paused: false, reason: null });
  first.items.push({ id: "1", prompt: "hello", yolo: false, remote: false });
  first.paused = true;
  assert.deepEqual(emptyQueue(), { items: [], paused: false, reason: null });
});

test("attachment wraps reference data in a labeled json fence", () => {
  assert.equal(
    attachment("Screenshot", '{"width":10}'),
    '\n\n[Screenshot — reference data captured by Velum]\n```json\n{"width":10}\n```',
  );
});
