import { test } from "node:test";
import assert from "node:assert/strict";
import { boardCounts, EMPTY_BOARD_COUNTS, filterCards } from "../../src/components/kanbanView.ts";
import type { Card } from "../../src/kanban.ts";

function card(id: string, extra: Partial<Card> = {}): Card {
  return { id, title: `Task ${id}`, description: "", column: "backlog", priority: "normal", ...extra };
}

const today = "2026-12-06";

test("filterCards matches title, description and assigned bot name", () => {
  const cards = [
    card("1", { title: "Ship release" }),
    card("2", { description: "fix parser" }),
    card("3", { assignment: { bot_id: "b1", cron: "", timezone: "", automatic: false } }),
  ];
  const bots = [{ id: "b1", name: "Builder" }];
  const all = { search: "", priority: "" as const, attentionOnly: false };
  assert.deepEqual(filterCards(cards, bots, { ...all, search: "ship" }, today).map((c) => c.id), ["1"]);
  assert.deepEqual(filterCards(cards, bots, { ...all, search: "PARSER" }, today).map((c) => c.id), ["2"]);
  assert.deepEqual(filterCards(cards, bots, { ...all, search: "builder" }, today).map((c) => c.id), ["3"]);
});

test("filterCards combines priority and attention filters", () => {
  const cards = [
    card("1", { column: "review", priority: "high" }),
    card("2", { column: "review", priority: "low" }),
    card("3", { priority: "high", due_date: "2026-12-01" }),
    card("4", { priority: "high" }),
  ];
  const base = { search: "", attentionOnly: true };
  assert.deepEqual(filterCards(cards, [], { ...base, priority: "" }, today).map((c) => c.id), ["1", "2", "3"]);
  assert.deepEqual(filterCards(cards, [], { ...base, priority: "high" }, today).map((c) => c.id), ["1", "3"]);
});

test("boardCounts summarizes attention, overdue, blocked and review cards", () => {
  const cards = [
    card("dep", { column: "done" }),
    card("review", { column: "review" }),
    card("late", { due_date: "2026-12-01" }),
    card("blocked", { dependencies: ["dep2"] }),
    card("dep2", { column: "progress" }),
    card("done-blocked", { column: "done", dependencies: ["missing"] }),
  ];
  const counts = boardCounts(cards, today);
  assert.equal(counts.review, 1);
  assert.equal(counts.overdue, 1);
  assert.equal(counts.blocked, 1);
  assert.equal(counts.attention, 3);
});

test("boardCounts is empty for an empty board", () => {
  assert.deepEqual(boardCounts([], today), EMPTY_BOARD_COUNTS);
});
