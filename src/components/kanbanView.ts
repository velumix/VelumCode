/** Pure board filtering and counters, kept out of KanbanPanel so they can be tested. */
import { isOverdue, needsAttention, taskBlockers, type Card } from "../kanban.ts";

export interface CardFilter {
  search: string;
  priority: Card["priority"] | "";
  attentionOnly: boolean;
}

/** Search matches title, description and the assigned bot's name. */
export function filterCards(cards: Card[], bots: { id: string; name: string }[], filter: CardFilter, today: string): Card[] {
  const query = filter.search.toLowerCase();
  return cards.filter((c) => {
    const botName = bots.find((b) => b.id === c.assignment?.bot_id)?.name || "";
    return (
      `${c.title} ${c.description} ${botName}`.toLowerCase().includes(query) &&
      (!filter.priority || c.priority === filter.priority) &&
      (!filter.attentionOnly || needsAttention(c, cards, today))
    );
  });
}

export interface BoardCounts {
  attention: number;
  overdue: number;
  blocked: number;
  review: number;
}

export const EMPTY_BOARD_COUNTS: BoardCounts = { attention: 0, overdue: 0, blocked: 0, review: 0 };

export function boardCounts(cards: Card[], today: string): BoardCounts {
  return {
    attention: cards.filter((c) => needsAttention(c, cards, today)).length,
    overdue: cards.filter((c) => isOverdue(c, today)).length,
    blocked: cards.filter((c) => c.column !== "done" && taskBlockers(c, cards).length > 0).length,
    review: cards.filter((c) => c.column === "review").length,
  };
}
