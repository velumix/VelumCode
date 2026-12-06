import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeActivityGroup, type DiffCounts, type ToolBlockModel } from "../../src/components/chatActivity.ts";
import type { Block } from "../../src/components/chatBlocks.ts";

function tool(id: number, name: string, extra: Partial<ToolBlockModel> = {}): ToolBlockModel {
  return { id, kind: "tool", taskId: "task", name, status: "completed", output: "", ...extra };
}

function reasoning(id: number, extra: Partial<Extract<Block, { kind: "reasoning" }>> = {}): Block {
  return { id, kind: "reasoning", rid: `r${id}`, text: "", open: true, startedAt: 0, ...extra };
}

test("summarizeActivityGroup keeps tool items, ignores other kinds, and marks the last running tool busy", () => {
  const summary = summarizeActivityGroup([
    reasoning(1, { text: "planning" }),
    tool(2, "bash", { status: "completed", detail: "npm test" }),
    tool(3, "bash", { status: "running", detail: "npm run build" }),
    { id: 4, kind: "assistant", text: "hi", open: false },
  ]);
  assert.equal(summary.tools.length, 2);
  assert.deepEqual(summary.tools.map((t) => t.id), [2, 3]);
  assert.equal(summary.busy, true);
  assert.equal(summary.currentSummary, "Shell: npm run build");
});

test("summarizeActivityGroup falls back to a generic in-progress summary", () => {
  const summary = summarizeActivityGroup([tool(1, "bash", { status: "running" })]);
  assert.equal(summary.currentSummary, "Shell in progress");
  assert.equal(summary.busy, true);
});

test("summarizeActivityGroup aggregates per-file diff counts and prefers mutated files", () => {
  const counts: Record<number, DiffCounts> = {
    1: { additions: 1, deletions: 0 },
    2: { additions: 3, deletions: 1 },
  };
  const summary = summarizeActivityGroup(
    [
      tool(1, "Read", { input: { file_path: "src/a.ts" } }),
      tool(2, "Edit", { input: { file_path: "src/a.ts" } }),
      tool(3, "Read", { input: { file_path: "src/b.ts" } }),
    ],
    (t) => counts[t.id] ?? null,
  );
  assert.deepEqual(summary.touchedFiles, [
    { path: "src/a.ts", mutated: true, additions: 4, deletions: 1 },
    { path: "src/b.ts", mutated: false, additions: 0, deletions: 0 },
  ]);
});

test("summarizeActivityGroup caps touched files at four with mutated files first", () => {
  const tools = Array.from({ length: 6 }, (_, i) => tool(i + 1, i === 5 ? "Edit" : "Read", { input: { file_path: `src/p${i}.ts` } }));
  const summary = summarizeActivityGroup(tools);
  assert.equal(summary.touchedFiles.length, 4);
  assert.equal(summary.touchedFiles[0]?.path, "src/p5.ts");
  assert.equal(summary.touchedFiles[0]?.mutated, true);
});

test("summarizeActivityGroup reports swarm workers and active workers", () => {
  const workers = JSON.stringify({
    workers: [
      { name: "A", provider: "bonsai", status: "completed" },
      { name: "B", provider: "claude", status: "running" },
      { name: "C", provider: "codex", status: "completed" },
    ],
  });
  const summary = summarizeActivityGroup([tool(1, "run_swarm", { status: "running", output: workers })]);
  assert.deepEqual(summary.swarmSummary, { workers: 3, active: 1 });
  assert.equal(summarizeActivityGroup([tool(1, "Read")]).swarmSummary, undefined);
});

test("summarizeActivityGroup flags failed and cancelled tools", () => {
  assert.equal(summarizeActivityGroup([tool(1, "bash", { status: "blocked" })]).failed, true);
  assert.equal(summarizeActivityGroup([tool(1, "bash", { status: "failed" })]).failed, true);
  assert.equal(summarizeActivityGroup([tool(1, "bash", { status: "cancelled" })]).stopped, true);
  assert.equal(summarizeActivityGroup([tool(1, "bash", { status: "completed" })]).failed, false);
  assert.equal(summarizeActivityGroup([tool(1, "bash", { status: "completed" })]).stopped, false);
});

test("summarizeActivityGroup previews the last open thought, truncated to 88 characters", () => {
  const long = "x".repeat(200);
  const summary = summarizeActivityGroup([
    reasoning(1, { text: "first thought", open: true }),
    reasoning(2, { text: `older\n${long}`, open: true }),
    reasoning(3, { text: "closed", open: false }),
  ]);
  assert.equal(summary.tools.length, 0);
  assert.equal(summary.thoughtPreview?.length, 88);
  assert.equal(summary.thoughtPreview, long.slice(0, 88));
});

test("summarizeActivityGroup labels category badges", () => {
  const summary = summarizeActivityGroup([
    tool(1, "bash"),
    tool(2, "Edit"),
    tool(3, "Read"),
  ]);
  const byKey = Object.fromEntries(summary.categoryBadges.map((b) => [b.key, b]));
  assert.deepEqual(byKey.shell, { key: "shell", label: "Shell", count: 1 });
  assert.deepEqual(byKey.file, { key: "file", label: "Files", count: 2 });
});
