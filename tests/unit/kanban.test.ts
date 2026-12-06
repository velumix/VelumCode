import { test } from "node:test";
import assert from "node:assert/strict";
import {
  taskBlockers,
  isOverdue,
  needsAttention,
  taskPrompt,
  type Card,
} from "../../src/kanban.ts";

function card(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "A task",
    description: "",
    column: "backlog",
    priority: "normal",
    ...overrides,
  };
}

test("taskBlockers lists unmet and deleted prerequisites", () => {
  const cards = [
    card({ id: "done", title: "Finished", column: "done" }),
    card({ id: "open", title: "In progress", column: "progress" }),
  ];
  assert.deepEqual(taskBlockers(card({ dependencies: ["done"] }), cards), []);
  assert.deepEqual(taskBlockers(card({ dependencies: ["open"] }), cards), ["In progress"]);
  assert.deepEqual(taskBlockers(card({ dependencies: ["missing"] }), cards), [
    "Deleted prerequisite",
  ]);
  assert.deepEqual(taskBlockers(card(), cards), []);
});

test("isOverdue compares the due date with today and ignores done cards", () => {
  assert.equal(isOverdue(card({ due_date: "2026-01-01" }), "2026-01-02"), true);
  assert.equal(isOverdue(card({ due_date: "2026-01-02" }), "2026-01-02"), false);
  assert.equal(isOverdue(card({ due_date: "2026-01-01", column: "done" }), "2026-01-02"), false);
  assert.equal(isOverdue(card(), "2026-01-02"), false);
});

test("needsAttention covers review, overdue and blocked cards", () => {
  const cards = [card({ id: "open", title: "Open", column: "progress" })];
  assert.equal(needsAttention(card({ column: "review" }), cards, "2026-01-02"), true);
  assert.equal(needsAttention(card({ due_date: "2026-01-01" }), cards, "2026-01-02"), true);
  assert.equal(needsAttention(card({ dependencies: ["open"] }), cards, "2026-01-02"), true);
  assert.equal(needsAttention(card(), cards, "2026-01-02"), false);
  assert.equal(needsAttention(card({ column: "done" }), cards, "2026-01-02"), false);
});

test("taskPrompt includes the task fields that matter to a bot", () => {
  const prompt = taskPrompt(
    card({
      id: "card-9",
      title: "Fix login",
      due_date: "2026-03-01",
      dependencies: ["card-1", "card-2"],
      description: "Details here",
    }),
  );
  assert.match(prompt, /^Work on this task: Fix login\nTask ID: card-9/);
  assert.match(prompt, /Due date: 2026-03-01/);
  assert.match(prompt, /Prerequisite task IDs \(verify these are Done first\): card-1, card-2/);
  assert.ok(prompt.endsWith("Details here"));
});
