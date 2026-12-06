/** Pure tool telemetry for the session dashboard, kept out of the component for testing. */
import { friendlyTool, toolCategory } from "../conversationUX.ts";

export interface ToolActionLike {
  name: string;
  status: string;
  reason?: string;
  durationMs?: number;
  detail?: string;
  output?: string;
  result?: string;
}

export type ToolCategoryFilter = "all" | "shell" | "file" | "search" | "git" | "error";

export interface ToolStats {
  cmdCount: number;
  fileCount: number;
  searchCount: number;
  gitCount: number;
  errorCount: number;
  total: number;
}

export function isErrorTool(tool: Pick<ToolActionLike, "status" | "reason">): boolean {
  return tool.status === "failed" || tool.status === "blocked" || tool.status === "rejected" || !!tool.reason;
}

export function toolStats(tools: ToolActionLike[]): ToolStats {
  let cmdCount = 0;
  let fileCount = 0;
  let searchCount = 0;
  let gitCount = 0;
  let errorCount = 0;
  for (const t of tools) {
    const cat = toolCategory(t.name);
    if (cat === "shell") cmdCount++;
    else if (cat === "git") gitCount++;
    else if (cat === "file") fileCount++;
    else if (cat === "search") searchCount++;
    if (isErrorTool(t)) errorCount++;
  }
  return { cmdCount, fileCount, searchCount, gitCount, errorCount, total: tools.length };
}

export interface ToolSummary<T extends ToolActionLike> {
  stats: ToolStats;
  totalDurationMs: number;
  avgDurationMs: number;
  slowest: T | null;
  successful: number;
}

export function summarizeTools<T extends ToolActionLike>(tools: T[]): ToolSummary<T> {
  const stats = toolStats(tools);
  const totalDurationMs = tools.reduce((acc, t) => acc + (t.durationMs || 0), 0);
  const avgDurationMs = tools.length > 0 ? Math.round(totalDurationMs / tools.length) : 0;
  const slowest = tools.length === 0 ? null : tools.reduce((max, t) => ((t.durationMs || 0) > (max.durationMs || 0) ? t : max), tools[0]);
  const successful = tools.filter((t) => t.status === "completed").length;
  return { stats, totalDurationMs, avgDurationMs, slowest, successful };
}

/** Search matches the raw and friendly tool name plus every recorded text field. */
export function filterTools<T extends ToolActionLike>(tools: T[], category: ToolCategoryFilter, search: string): T[] {
  const q = search.trim().toLowerCase();
  return tools.filter((tool) => {
    const cat = toolCategory(tool.name);
    if (category !== "all" && category !== "error" && cat !== category) return false;
    if (category === "error" && !isErrorTool(tool)) return false;
    if (!q) return true;
    const matchName = tool.name.toLowerCase().includes(q) || friendlyTool(tool.name).toLowerCase().includes(q);
    const matchDetail = tool.detail?.toLowerCase().includes(q);
    const matchOutput = tool.output?.toLowerCase().includes(q);
    const matchResult = tool.result?.toLowerCase().includes(q);
    const matchReason = tool.reason?.toLowerCase().includes(q);
    return Boolean(matchName || matchDetail || matchOutput || matchResult || matchReason);
  });
}
