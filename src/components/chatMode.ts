/** Pure chat-view mode state, kept out of the component so it can be tested. */

export type ChatMode = "stream" | "split" | "dashboard";
export type DashboardTab = "diff" | "tasks" | "activity" | "telemetry" | "github";
export interface DashboardTabRequest {
  tab: DashboardTab;
  seq: number;
}

export const CHAT_MODE_KEY = "velum:chat-mode";

/** Unknown or missing values fall back to the focused stream view. */
export function readChatMode(raw: string | null): ChatMode {
  return raw === "split" || raw === "dashboard" || raw === "stream" ? raw : "stream";
}

/** A new request always has a fresh sequence number so the dashboard re-opens. */
export function nextDashboardTabRequest(previous: DashboardTabRequest | null, tab: DashboardTab): DashboardTabRequest {
  return { tab, seq: (previous?.seq ?? 0) + 1 };
}
