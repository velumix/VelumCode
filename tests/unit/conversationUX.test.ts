import { test } from "node:test";
import assert from "node:assert/strict";
import {
  projectName,
  correctionPrompt,
  lessonDraft,
  lessonTitle,
  lastMatch,
  recoverableRequest,
  latestRecovery,
  groupActivity,
  friendlyTool,
  extractToolSnippet,
  toolCategory,
  statusTone,
  fmtToolDuration,
  filterSlashCommands,
  SLASH_COMMANDS,
} from "../../src/conversationUX.ts";

test("projectName keeps the final path segment", () => {
  assert.equal(projectName("C:\\work\\Velum Code\\"), "Velum Code");
  assert.equal(projectName("/home/me/project"), "project");
  assert.equal(projectName("C:\\work\\Velum Code"), "Velum Code");
  assert.equal(projectName(""), "Choose a project");
});

test("correctionPrompt quotes the answer and truncates it to 600 characters", () => {
  const prompt = correctionPrompt("x".repeat(700), "  be shorter  ");
  const excerpt = prompt.split("\n")[1];
  assert.equal(Array.from(excerpt).length, 600);
  assert.match(prompt, /^Please correct this earlier response:\n/);
  assert.ok(prompt.endsWith("What to change:\nbe shorter"));
});

test("lessonDraft trims and caps at 1200 characters", () => {
  assert.equal(lessonDraft("  keep this  "), "keep this");
  assert.equal(Array.from(lessonDraft("y".repeat(1300))).length, 1200);
});

test("lessonTitle uses the first line, collapses whitespace and caps length", () => {
  assert.equal(lessonTitle("  Fix   the build\nsecond line"), "Fix the build");
  assert.equal(lessonTitle(""), "Project lesson");
  const title = lessonTitle("z".repeat(400));
  assert.ok(Array.from(title).length <= 80);
  assert.ok(new TextEncoder().encode(title).length <= 160);
});

test("lastMatch finds the last matching item", () => {
  assert.equal(
    lastMatch([1, 2, 3, 4], (n) => n % 2 === 0),
    4,
  );
  assert.equal(lastMatch([], () => true), undefined);
});

test("recoverableRequest only accepts real prompts and known statuses", () => {
  assert.deepEqual(recoverableRequest("failed", "try again"), {
    prompt: "try again",
    status: "failed",
  });
  assert.equal(recoverableRequest("failed", "   "), undefined);
  assert.equal(recoverableRequest("running", "hello"), undefined);
});

test("latestRecovery stops at the newest user block", () => {
  const blocks = [
    { kind: "info", recovery: { prompt: "old", status: "failed" as const } },
    { kind: "user" },
    { kind: "info" },
  ];
  assert.equal(latestRecovery(blocks), undefined);
  assert.equal(
    latestRecovery([{ kind: "user" }, { kind: "info", recovery: { prompt: "new", status: "blocked" as const } }])
      ?.recovery?.prompt,
    "new",
  );
});

test("groupActivity groups consecutive tool blocks only when enabled", () => {
  const blocks = [
    { kind: "tool", id: 1 },
    { kind: "tool", id: 2 },
    { kind: "text", id: 3 },
    { kind: "tool", id: 4 },
  ];
  const plain = groupActivity(blocks, false);
  assert.equal(plain.length, 4);
  const grouped = groupActivity(blocks, true);
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].kind, "activity_group");
  assert.deepEqual(
    grouped[0].kind === "activity_group" ? grouped[0].items.map((item) => item.id) : [],
    [1, 2],
  );
  const custom = groupActivity(blocks, true, ["text"]);
  assert.equal(custom[0].kind, "block");
  assert.equal(custom[2].kind, "activity_group");
});

test("friendlyTool maps known tools and falls back to the raw name", () => {
  assert.equal(friendlyTool("read_file"), "Read");
  assert.equal(friendlyTool("custom_tool"), "custom_tool");
});

test("extractToolSnippet prefers detail then command and path hints", () => {
  assert.equal(extractToolSnippet("read_file", undefined, undefined, "  src/main.ts  "), "src/main.ts");
  assert.equal(extractToolSnippet("npm test"), "npm test");
  assert.equal(extractToolSnippet("shell", "Command: git status --short"), "git status --short");
  assert.equal(extractToolSnippet("read_file", "Path: C:\\repo\\file.ts"), "C:\\repo\\file.ts");
  assert.equal(extractToolSnippet("shell", "$ cargo build"), "cargo build");
  assert.equal(extractToolSnippet("search", "Query: provider events"), "provider events");
  assert.equal(extractToolSnippet("git", "diff --git a/src/App.tsx b/src/App.tsx"), "src/App.tsx");
  assert.equal(extractToolSnippet("read_file", "src/index.css"), "src/index.css");
  assert.equal(extractToolSnippet("read_file", "{\"json\":true}"), undefined);
  assert.equal(extractToolSnippet("read_file", ""), undefined);
});

test("toolCategory classifies by tool name", () => {
  assert.equal(toolCategory("run_command"), "shell");
  assert.equal(toolCategory("git_diff"), "git");
  assert.equal(toolCategory("workspace_search"), "search");
  assert.equal(toolCategory("read_file"), "file");
  assert.equal(toolCategory("delegate_task"), "mcp");
});

test("statusTone maps statuses to ok, bad or busy", () => {
  assert.equal(statusTone("completed"), "ok");
  assert.equal(statusTone("failed"), "bad");
  assert.equal(statusTone("blocked"), "bad");
  assert.equal(statusTone("running"), "busy");
});

test("fmtToolDuration formats milliseconds, seconds and minutes", () => {
  assert.equal(fmtToolDuration(250), "250ms");
  assert.equal(fmtToolDuration(1500), "1.5s");
  assert.equal(fmtToolDuration(12_000), "12s");
  assert.equal(fmtToolDuration(65_000), "1m 5s");
});

test("filterSlashCommands requires a slash and matches command, label or description", () => {
  assert.deepEqual(filterSlashCommands("fix"), []);
  assert.equal(filterSlashCommands("/").length, SLASH_COMMANDS.length);
  const te = filterSlashCommands("/te");
  assert.ok(te.some((command) => command.command === "/test"));
  assert.ok(
    te.every((command) =>
      `${command.command} ${command.label} ${command.description}`.toLowerCase().includes("te"),
    ),
  );
  assert.ok(filterSlashCommands("/swarm").some((command) => command.command === "/swarm"));
  assert.ok(filterSlashCommands("/provider").some((command) => command.command === "/swarm"));
});
