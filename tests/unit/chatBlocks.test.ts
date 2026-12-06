import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractSwarmCards,
  extractToolFilePath,
  getBotStarters,
  turnTouchedFiles,
  type Block,
} from "../../src/components/chatBlocks.ts";
import type { BotIdentity } from "../../src/bots.ts";

function tool(id: number, name: string, extra: Partial<Extract<Block, { kind: "tool" }>> = {}): Block {
  return { id, kind: "tool", taskId: "task", name, status: "done", output: "", ...extra };
}

test("turnTouchedFiles prefers mutated files over read-only ones in the same turn", () => {
  const blocks: Block[] = [
    { id: 1, kind: "user", text: "change it" },
    tool(2, "Read", { input: { file_path: "src/read.ts" } }),
    tool(3, "Edit", { input: { file_path: "src/edited.ts" } }),
    { id: 4, kind: "assistant", text: "done", open: false },
  ];
  assert.deepEqual(turnTouchedFiles(blocks, 4), ["src/edited.ts"]);
});

test("turnTouchedFiles falls back to any structured file when nothing was mutated", () => {
  const blocks: Block[] = [
    { id: 1, kind: "user", text: "look" },
    tool(2, "Read", { input: { file_path: "src/one.ts" } }),
    tool(3, "inspect_file", { input: { path: "src/two.ts" } }),
    { id: 4, kind: "assistant", text: "seen", open: false },
  ];
  assert.deepEqual(turnTouchedFiles(blocks, 4), ["src/one.ts", "src/two.ts"]);
});

test("turnTouchedFiles falls back to path-like text and skips URLs and jsonl logs", () => {
  const blocks: Block[] = [
    { id: 1, kind: "user", text: "go" },
    tool(2, "shell", { output: "wrote src/new.ts\nGET https://example.com/a.ts\nlog at run.jsonl" }),
    { id: 3, kind: "assistant", text: "ok", open: false },
  ];
  assert.deepEqual(turnTouchedFiles(blocks, 3), ["src/new.ts"]);
});

test("turnTouchedFiles returns nothing for an unknown assistant id or an empty turn", () => {
  const blocks: Block[] = [
    { id: 1, kind: "user", text: "hi" },
    { id: 2, kind: "assistant", text: "hello", open: false },
  ];
  assert.deepEqual(turnTouchedFiles(blocks, 99), []);
  assert.deepEqual(turnTouchedFiles([], 1), []);
});

test("extractToolFilePath prefers structured input paths", () => {
  assert.equal(
    extractToolFilePath({ id: 1, kind: "tool", taskId: "t", name: "Read", status: "done", output: "", detail: "ignored", input: { file_path: "  src/a.ts  " } }),
    "src/a.ts",
  );
});

test("extractToolFilePath accepts a path-like detail for structured tools only", () => {
  assert.equal(
    extractToolFilePath({ id: 1, kind: "tool", taskId: "t", name: "Read", status: "done", output: "", detail: "src/lib/b.ts" }),
    "src/lib/b.ts",
  );
  assert.equal(
    extractToolFilePath({ id: 2, kind: "tool", taskId: "t", name: "Read", status: "done", output: "", detail: "git status" }),
    undefined,
  );
  assert.equal(
    extractToolFilePath({ id: 3, kind: "tool", taskId: "t", name: "shell", status: "done", output: "", detail: "src/c.ts" }),
    undefined,
  );
});

test("extractSwarmCards parses worker lists, caps them at eight, and truncates summaries", () => {
  const workers = Array.from({ length: 10 }, (_, i) => ({
    name: `W${i}`,
    provider: "bonsai",
    status: "completed",
    response: "x".repeat(400),
  }));
  const cards = extractSwarmCards("run_swarm", JSON.stringify({ workers }));
  assert.equal(cards.length, 8);
  assert.equal(cards[0]?.name, "W0");
  assert.equal(cards[0]?.summary.length, 320);
});

test("extractSwarmCards parses delegate responses and ignores other tools", () => {
  const cards = extractSwarmCards("delegate_task", JSON.stringify({ provider: "claude", response: "done", elapsed_sec: 2.5 }));
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.provider, "claude");
  assert.equal(cards[0]?.summary, "done");
  assert.equal(cards[0]?.elapsedSec, 2.5);

  assert.deepEqual(extractSwarmCards("Read", JSON.stringify({ workers: [{ name: "A" }] })), []);
  assert.deepEqual(extractSwarmCards("run_swarm", "not json"), []);
  assert.deepEqual(extractSwarmCards("run_swarm", "  "), []);
});

test("getBotStarters matches bot roles and falls back to the generic starters", () => {
  assert.equal(getBotStarters(null).length, 3);
  assert.equal(getBotStarters({ name: "Bonsai Reviewer" } as BotIdentity)[0]?.label, "Review Git diff");
  assert.equal(getBotStarters({ name: "X", role: "Implementation" } as BotIdentity)[0]?.label, "Implement next feature");
  assert.equal(getBotStarters({ name: "X", role: "Investigation" } as BotIdentity)[0]?.label, "Explain architecture");
  assert.equal(getBotStarters({ name: "Neon", role: "Helper" } as BotIdentity)[0]?.label, "Work with Neon");
});
