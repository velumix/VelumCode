import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendToolOutput,
  appendToolResult,
  applyStreamDelta,
  applyToolInput,
  applyToolPolicy,
  closeReasoning,
  finishTool,
  finishTurnBlocks,
  startTool,
} from "../../src/components/agentSessionEvents.ts";
import type { Block } from "../../src/components/chatBlocks.ts";

function ids() {
  let id = 0;
  return () => ++id;
}

function reasoningBlock(id: number, extra: Partial<Extract<Block, { kind: "reasoning" }>> = {}): Block {
  return { id, kind: "reasoning", rid: `r${id}`, text: "", open: true, startedAt: 100, ...extra };
}

function toolBlock(id: number, extra: Partial<Extract<Block, { kind: "tool" }>> = {}): Block {
  return { id, kind: "tool", taskId: `t${id}`, name: "bash", status: "running", output: "", ...extra };
}

test("closeReasoning seals open thoughts with a duration and leaves closed blocks alone", () => {
  const closed = closeReasoning([reasoningBlock(1, { startedAt: 100 }), reasoningBlock(2, { open: false, durationMs: 7 })], 250);
  assert.deepEqual(closed[0], { id: 1, kind: "reasoning", rid: "r1", text: "", open: false, startedAt: 100, durationMs: 150 });
  assert.equal((closed[1] as Extract<Block, { kind: "reasoning" }>).durationMs, 7);
});

test("closeReasoning returns the same array when nothing is open", () => {
  const blocks: Block[] = [reasoningBlock(1, { open: false })];
  assert.equal(closeReasoning(blocks), blocks);
});

test("applyStreamDelta appends reasoning text into an existing thought", () => {
  const next = applyStreamDelta([reasoningBlock(1, { text: "a" })], { assistant: "", reasoning: [["r1", "b"]] }, ids(), 500);
  assert.equal(next.length, 1);
  assert.equal((next[0] as Extract<Block, { kind: "reasoning" }>).text, "ab");
});

test("applyStreamDelta opens a new thought and closes it when the answer starts", () => {
  const thought = applyStreamDelta([], { assistant: "", reasoning: [["r1", "plan"]] }, ids(), 100);
  const next = applyStreamDelta(thought, { assistant: "hello", reasoning: [] }, ids(), 500);
  assert.equal(next.length, 2);
  const [sealed, answer] = next;
  assert.equal(sealed?.kind, "reasoning");
  assert.equal((sealed as Extract<Block, { kind: "reasoning" }>).open, false);
  assert.equal((sealed as Extract<Block, { kind: "reasoning" }>).durationMs, 400);
  assert.equal(answer?.kind, "assistant");
  assert.equal((answer as Extract<Block, { kind: "assistant" }>).open, true);
  assert.equal((answer as Extract<Block, { kind: "assistant" }>).text, "hello");
});

test("applyStreamDelta appends to the open assistant block instead of stacking new ones", () => {
  const first = applyStreamDelta([], { assistant: "hel", reasoning: [] }, ids(), 500);
  const second = applyStreamDelta(first, { assistant: "lo", reasoning: [] }, ids(), 500);
  assert.equal(second.length, 1);
  assert.equal((second[0] as Extract<Block, { kind: "assistant" }>).text, "hello");
});

test("tool helpers target only the matching tool block", () => {
  const blocks: Block[] = [toolBlock(1), toolBlock(2)];
  assert.equal((applyToolInput(blocks, "t1", { input: { path: "a.ts" }, detail: "d" })[0] as Extract<Block, { kind: "tool" }>).detail, "d");
  assert.equal((applyToolPolicy(blocks, "t2", "allow")[1] as Extract<Block, { kind: "tool" }>).policy, "allow");
  assert.equal((appendToolOutput(blocks, "t1", "out")[0] as Extract<Block, { kind: "tool" }>).output, "out");
});

test("finishTool records status, reason and a minimum duration", () => {
  const [done] = finishTool([toolBlock(1, { startedAt: 100 })], "t1", "completed", "ok", 100);
  assert.equal((done as Extract<Block, { kind: "tool" }>).status, "completed");
  assert.equal((done as Extract<Block, { kind: "tool" }>).reason, "ok");
  assert.equal((done as Extract<Block, { kind: "tool" }>).durationMs, 1);
});

test("startTool closes open thoughts and ignores duplicate task ids", () => {
  const nextId = ids();
  const next = startTool([reasoningBlock(1)], { taskId: "t9", name: "bash", detail: "ls" }, nextId, 500);
  assert.equal(next.length, 2);
  assert.equal((next[0] as Extract<Block, { kind: "reasoning" }>).open, false);
  assert.equal((next[1] as Extract<Block, { kind: "tool" }>).taskId, "t9");

  const before = [toolBlock(1, { taskId: "t9" })];
  assert.equal(startTool(before, { taskId: "t9", name: "bash" }, nextId), before);
});

test("appendToolResult attaches to a known task or creates a detached block", () => {
  const attached = appendToolResult([toolBlock(1)], "t1", "call", "one", ids());
  assert.equal((attached[0] as Extract<Block, { kind: "tool" }>).result, "one");

  const detached = appendToolResult([], undefined, "call_x", "two", ids());
  assert.equal(detached.length, 1);
  const block = detached[0] as Extract<Block, { kind: "tool" }>;
  assert.equal(block.taskId, "detached-1");
  assert.equal(block.name, "call_x");
  assert.equal(block.status, "completed");
});

test("finishTurnBlocks seals open blocks and appends the final answer", () => {
  const next = finishTurnBlocks(
    [reasoningBlock(1), { id: 2, kind: "assistant", text: "part", open: true }, toolBlock(3)],
    { status: "completed", finalText: "full answer", needsFinal: true },
    ids(),
    500,
  );
  assert.equal(next.length, 4);
  assert.equal((next[0] as Extract<Block, { kind: "reasoning" }>).open, false);
  assert.equal((next[1] as Extract<Block, { kind: "assistant" }>).open, false);
  assert.equal((next[2] as Extract<Block, { kind: "tool" }>).status, "completed");
  assert.equal((next[3] as Extract<Block, { kind: "assistant" }>).text, "full answer");
});

test("finishTurnBlocks does not duplicate a final answer that already streamed", () => {
  const next = finishTurnBlocks([{ id: 1, kind: "assistant", text: "streamed", open: true }], { status: "completed", finalText: "streamed", needsFinal: false }, ids());
  assert.equal(next.length, 1);
});

test("finishTurnBlocks surfaces failed, blocked and cancelled turns", () => {
  const failed = finishTurnBlocks([], { status: "failed", reason: "boom", needsFinal: false }, ids());
  assert.equal((failed[0] as Extract<Block, { kind: "notice" }>).tone, "error");
  assert.equal((failed[0] as Extract<Block, { kind: "notice" }>).text, "boom");

  const cancelled = finishTurnBlocks([], { status: "cancelled", reason: "user stop", needsFinal: false }, ids());
  assert.equal((cancelled[0] as Extract<Block, { kind: "notice" }>).tone, "info");
  assert.equal((cancelled[0] as Extract<Block, { kind: "notice" }>).text, "Stopped. user stop");

  const fallback = finishTurnBlocks([], { status: "blocked", needsFinal: false }, ids());
  assert.match((fallback[0] as Extract<Block, { kind: "notice" }>).text, /failed without an error description/);
});
