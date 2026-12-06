import { useCallback, useEffect, useState } from "react";
import {
  CHAT_MODE_KEY,
  nextDashboardTabRequest,
  readChatMode,
  type ChatMode,
  type DashboardTab,
  type DashboardTabRequest,
} from "./chatMode";

/** Conversation view mode plus dashboard tab requests, persisted across tabs. */
export function useChatMode() {
  const [chatMode, setChatMode] = useState<ChatMode>(() => {
    try {
      return readChatMode(localStorage.getItem(CHAT_MODE_KEY));
    } catch {
      return "stream";
    }
  });
  const [dashboardTabReq, setDashboardTabReq] = useState<DashboardTabRequest | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CHAT_MODE_KEY, chatMode);
    } catch {
      // Preferences are optional.
    }
  }, [chatMode]);

  /** Ask the dashboard to open one tab without changing the view mode. */
  const requestDashboardTab = useCallback((tab: DashboardTab) => {
    setDashboardTabReq((previous) => nextDashboardTabRequest(previous, tab));
  }, []);

  /** Switch to Split Studio and ask the dashboard to open one tab. */
  const openDashboardTab = useCallback((tab: DashboardTab) => {
    setChatMode("split");
    requestDashboardTab(tab);
  }, [requestDashboardTab]);

  return { chatMode, setChatMode, dashboardTabReq, requestDashboardTab, openDashboardTab };
}
