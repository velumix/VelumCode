import { test } from "node:test";
import assert from "node:assert/strict";
import { filterTools, isErrorTool, summarizeTools, toolStats, type ToolActionLike } from "../../src/components/dashboardStats.ts";

function tool(name: string, extra: Partial<ToolActionLike> = {}): ToolActionLike {
  return { name, status: "completed", ...extra };
}

test("isErrorTool covers failed, blocked, rejected and reasoned tools", () => {
  assert.equal(isErrorTool({ status: "failed" }), true);
  assert.equal(isErrorTool({ status: "blocked" }), true);
  assert.equal(isErrorTool({ status: "rejected" }), true);
  assert.equal(isErrorTool({ status: "completed", reason: "denied" }), true);
  assert.equal(isErrorTool({ status: "completed" }), false);
});

test("toolStats categorizes tools and counts errors", () => {
  const stats = toolStats([
    tool("bash"),
    tool("Edit"),
    tool("Read"),
    tool("git_diff"),
    tool("grep", { status: "failed" }),
  ]);
  assert.equal(stats.cmdCount, 1);
  assert.equal(stats.fileCount, 2);
  assert.equal(stats.searchCount, 1);
  assert.equal(stats.gitCount, 1);
  assert.equal(stats.errorCount, 1);
  assert.equal(stats.total, 5);
});

test("summarizeTools totals, averages, finds the slowest and counts successes", () => {
  const tools = [
    tool("bash", { durationMs: 100 }),
    tool("Edit", { durationMs: 300 }),
    tool("Read", { durationMs: 200, status: "running" }),
  ];
  const summary = summarizeTools(tools);
  assert.equal(summary.totalDurationMs, 600);
  assert.equal(summary.avgDurationMs, 200);
  assert.equal(summary.slowest?.name, "Edit");
  assert.equal(summary.successful, 2);
});

test("summarizeTools handles an empty list", () => {
  const summary = summarizeTools([]);
  assert.equal(summary.totalDurationMs, 0);
  assert.equal(summary.avgDurationMs, 0);
  assert.equal(summary.slowest, null);
  assert.equal(summary.successful, 0);
});

test("filterTools narrows by category and error state", () => {
  const tools = [tool("bash"), tool("Edit"), tool("grep"), tool("git_diff", { status: "failed" })];
  assert.deepEqual(filterTools(tools, "shell", "").map((t) => t.name), ["bash"]);
  assert.deepEqual(filterTools(tools, "error", "").map((t) => t.name), ["git_diff"]);
  assert.deepEqual(filterTools(tools, "all", "").map((t) => t.name), ["bash", "Edit", "grep", "git_diff"]);
});

test("filterTools searches name, friendly name and recorded text", () => {
  const tools = [
    tool("bash", { output: "npm test failed" }),
    tool("Read", { detail: "src/kanban.ts" }),
    tool("Edit", { result: "patched" }),
    tool("grep", { reason: "policy denied" }),
  ];
  assert.deepEqual(filterTools(tools, "all", "npm").map((t) => t.name), ["bash"]);
  assert.deepEqual(filterTools(tools, "all", "kanban").map((t) => t.name), ["Read"]);
  assert.deepEqual(filterTools(tools, "all", "patched").map((t) => t.name), ["Edit"]);
  assert.deepEqual(filterTools(tools, "all", "denied").map((t) => t.name), ["grep"]);
  assert.deepEqual(filterTools(tools, "all", "  ").length, 4);
});
