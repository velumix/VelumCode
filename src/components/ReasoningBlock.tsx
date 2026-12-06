import { memo, useState } from "react";
import Markdown from "./Markdown";
import Icon from "./Icon";
import type { Block } from "./chatBlocks";

const ReasoningBlock = memo(function ReasoningBlock({ block }: { block: Extract<Block, { kind: "reasoning" }> }) {
  const [expanded, setExpanded] = useState(false);
  const text = block.text.trim();
  const seconds = block.durationMs == null ? null : Math.round(block.durationMs / 1000);
  const label = block.open ? "Thinking…" : seconds != null && seconds >= 2 ? `Thought for ${seconds}s` : "Thought briefly";
  const latest = block.open && !expanded ? text.split("\n").filter(Boolean).pop() ?? "" : "";
  return (
    <div className={`reasoning-block${block.open ? " live" : ""}`}>
      <button
        type="button"
        className="reasoning-head"
        onClick={() => { if (text) setExpanded((value) => !value); }}
        aria-expanded={text ? expanded : undefined}
        disabled={!text}
      >
        <Icon name="sparkles" size={13} />
        <span className="reasoning-label">{label}</span>
        {latest && <span className="reasoning-preview">{latest}</span>}
        {text && <span className="tool-caret" aria-hidden="true">{expanded ? "▾" : "▸"}</span>}
      </button>
      {expanded && text && <div className="reasoning-body"><Markdown text={text} /></div>}
    </div>
  );
});

export default ReasoningBlock;
