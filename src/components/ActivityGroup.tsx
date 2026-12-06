import { memo } from "react";
import AgentActivity from "./AgentActivity";
import ReasoningBlock from "./ReasoningBlock";
import ToolBlock from "./ToolBlock";
import { editDiff } from "./chatText";
import { getDiffStats } from "./diffViewer";
import { summarizeActivityGroup } from "./chatActivity";
import type { Block } from "./chatBlocks";

/** One folded run of tool calls and thinking, memoized so unrelated chat
    re-renders (composer keystrokes, elapsed ticks) skip the aggregation. */
const ActivityGroup = memo(function ActivityGroup({
  items,
  onInspectFile,
  onOpenDashboard,
}: {
  items: Block[];
  onInspectFile?: (path: string) => void;
  onOpenDashboard: () => void;
}) {
  const summary = summarizeActivityGroup(items, (tool) => {
    if (!tool.input) return null;
    const diff = editDiff(tool.name, tool.input);
    return diff ? getDiffStats(diff) : null;
  });

  if (!summary.tools.length) {
    return <>{items.map((item) => (item.kind === "reasoning" ? <ReasoningBlock key={item.id} block={item} /> : null))}</>;
  }

  return (
    <AgentActivity
      count={summary.tools.length}
      current={summary.currentSummary}
      failed={summary.failed}
      stopped={summary.stopped}
      busy={summary.busy}
      touchedFiles={summary.touchedFiles}
      categoryBadges={summary.categoryBadges}
      thoughtPreview={summary.thoughtPreview}
      swarmSummary={summary.swarmSummary}
      onInspectFile={onInspectFile}
      onOpenDashboard={onOpenDashboard}
    >
      {items.map((item) =>
        item.kind === "tool" ? (
          <ToolBlock key={item.id} block={item} onInspectFile={onInspectFile} />
        ) : item.kind === "reasoning" ? (
          <ReasoningBlock key={item.id} block={item} />
        ) : null,
      )}
    </AgentActivity>
  );
});

export default ActivityGroup;
