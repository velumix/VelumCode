/** Pure aggregation for one folded activity group, shared by ChatView and its tests. */
import {
  extractSwarmCards,
  extractToolFilePath,
  MUTATING_FILE_TOOLS,
  SWARM_TOOL_NAMES,
  type Block,
} from "./chatBlocks.ts";
import { extractToolSnippet, friendlyTool, lastMatch, statusTone, toolCategory } from "../conversationUX.ts";
import type { ActivityCategoryBadge, ActivityFileChip } from "./AgentActivity";

export type ToolBlockModel = Extract<Block, { kind: "tool" }>;

export interface DiffCounts {
  additions: number;
  deletions: number;
}

export interface ActivityGroupSummary {
  tools: ToolBlockModel[];
  currentSummary: string;
  thoughtPreview?: string;
  touchedFiles: ActivityFileChip[];
  categoryBadges: ActivityCategoryBadge[];
  swarmSummary?: { workers: number; active: number };
  failed: boolean;
  stopped: boolean;
  busy: boolean;
}

const CATEGORY_LABELS: Record<string, string> = {
  file: "Files",
  shell: "Shell",
  search: "Search",
  git: "Git",
  mcp: "MCP",
};

/**
 * Fold one activity group's blocks into the values AgentActivity renders.
 * `diffCountsOf` is injected so this module stays free of the JSX diff viewer
 * and can run under `node --test`.
 */
export function summarizeActivityGroup(
  items: Block[],
  diffCountsOf: (tool: ToolBlockModel) => DiffCounts | null = () => null,
): ActivityGroupSummary {
  const tools = items.filter((item): item is ToolBlockModel => item.kind === "tool");

  const current = lastMatch(tools, (tool) => statusTone(tool.status) === "busy");
  const currentDetail = current?.detail || (current ? extractToolSnippet(current.name, current.output, current.result) : undefined);
  const currentSummary = current
    ? currentDetail
      ? `${friendlyTool(current.name)}: ${currentDetail}`
      : `${friendlyTool(current.name)} in progress`
    : "";

  const openThought = lastMatch(
    items.filter((item): item is Extract<Block, { kind: "reasoning" }> => item.kind === "reasoning"),
    (reasoning) => reasoning.open && Boolean(reasoning.text.trim()),
  );
  const thoughtPreview = openThought
    ? (openThought.text.trim().split("\n").filter(Boolean).pop() ?? "").slice(0, 88)
    : undefined;

  const fileMap = new Map<string, ActivityFileChip>();
  const categoryCounts = new Map<string, number>();
  let swarmWorkers = 0;
  let swarmActive = 0;

  for (const tool of tools) {
    const category = toolCategory(tool.name);
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);

    const path = extractToolFilePath(tool);
    if (path) {
      const mutated = MUTATING_FILE_TOOLS.has(tool.name);
      const counts = diffCountsOf(tool);
      const previous = fileMap.get(path);
      fileMap.set(path, {
        path,
        mutated: Boolean(previous?.mutated || mutated),
        additions: (previous?.additions ?? 0) + (counts?.additions ?? 0),
        deletions: (previous?.deletions ?? 0) + (counts?.deletions ?? 0),
      });
    }

    if (SWARM_TOOL_NAMES.has(tool.name)) {
      const cards = extractSwarmCards(tool.name, [tool.output, tool.result].filter(Boolean).join("\n"));
      swarmWorkers += Math.max(cards.length, tool.name.includes("run_swarm") ? 2 : 1);
      if (statusTone(tool.status) === "busy") swarmActive++;
    }
  }

  const touchedFiles = Array.from(fileMap.values())
    .sort((a, b) => Number(b.mutated) - Number(a.mutated))
    .slice(0, 4);

  const categoryBadges: ActivityCategoryBadge[] = Array.from(categoryCounts.entries()).map(([key, count]) => ({
    key,
    label: CATEGORY_LABELS[key] ?? key,
    count,
  }));

  return {
    tools,
    currentSummary,
    thoughtPreview,
    touchedFiles,
    categoryBadges,
    swarmSummary: swarmWorkers > 0 ? { workers: swarmWorkers, active: swarmActive } : undefined,
    failed: tools.some((tool) => ["failed", "blocked", "rejected"].includes(tool.status)),
    stopped: tools.some((tool) => tool.status === "cancelled"),
    busy: Boolean(current),
  };
}
