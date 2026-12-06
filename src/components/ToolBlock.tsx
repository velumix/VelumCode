import { memo, useMemo, useState } from "react";
import { usePreferences } from "../preferences";
import Icon from "./Icon";
import CopyButton from "./CopyButton";
import { DiffLines, getDiffStats } from "./diffViewer";
import { capped, editDiff, isPlainAllow, preview } from "./chatText";
import { extractSwarmCards, extractToolFilePath, type Block, type ParsedSwarmCard } from "./chatBlocks";
import { extractToolSnippet, fmtToolDuration, friendlyTool, statusTone, toolCategory } from "../conversationUX";

function SwarmResultView({ cards }: { cards: ParsedSwarmCard[] }) {
  if (!cards.length) return null;
  return (
    <div className="swarm-worker-cards">
      {cards.map((card, idx) => {
        const bad = /fail|err|timeout|block/i.test(card.status);
        const busy = /run|work|pend/i.test(card.status);
        return (
          <div key={`${card.name}-${idx}`} className={`swarm-worker-card${bad ? " bad" : busy ? " busy" : " ok"}`}>
            <div className="swarm-worker-head">
              <span className={`tool-dot ${bad ? "bad" : busy ? "busy" : "ok"}`} aria-hidden="true" />
              <strong>{card.name}</strong>
              <span className="swarm-worker-prov">{card.provider}{card.model ? ` · ${card.model}` : ""}</span>
              {card.elapsedSec != null && <span className="swarm-worker-time">{card.elapsedSec.toFixed(1)}s</span>}
            </div>
            {card.summary && <p className="swarm-worker-summary">{card.summary}</p>}
          </div>
        );
      })}
    </div>
  );
}

const ToolBlock = memo(function ToolBlock({ block, onInspectFile }: { block: Extract<Block, { kind: "tool" }>; onInspectFile?: (path: string) => void }) {
  const { settings } = usePreferences();
  const [override, setOverride] = useState<boolean | null>(null);
  const open = override ?? settings.toolOutput === "expanded";
  const tone = statusTone(block.status);
  const category = toolCategory(block.name);
  const body = [block.output, block.result].filter((s) => s && s.length > 0).join("\n");
  const { head, rest } = preview(body || (block.status === "running" ? "…" : ""));
  const detail = block.detail || extractToolSnippet(block.name, block.output, block.result);
  const filePath = useMemo(() => extractToolFilePath(block), [block]);
  const diff = useMemo(() => (block.input ? editDiff(block.name, block.input) : null), [block.name, block.input]);
  const diffStats = useMemo(() => (diff ? getDiffStats(diff) : null), [diff]);
  const swarmCards = useMemo(() => extractSwarmCards(block.name, body), [block.name, body]);
  const showDiff = Boolean(diff && (open || settings.toolOutput !== "collapsed"));
  const showBody = Boolean(body && (open || (!diff && !swarmCards.length && settings.toolOutput !== "collapsed") || tone === "bad"));
  return (
    <div className={`tool-card ${tone} cat-${category}`}>
      <div className="tool-head-row">
        <button type="button" className="tool-head" onClick={() => setOverride(!open)} aria-expanded={open}>
          <span className={`tool-dot ${tone}`} aria-hidden="true" />
          <span className="tool-name" title={block.name}>
            {friendlyTool(block.name)}
          </span>
          {block.parent && <span className="tool-subagent" title="Run by a subagent">subagent</span>}
          {detail && (
            <code className="tool-target-pill" title={detail}>
              {detail}
            </code>
          )}
          {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) && (
            <span className="tool-diff-stats" title={`+${diffStats.additions} additions, -${diffStats.deletions} deletions`}>
              {diffStats.additions > 0 && <em className="add">+{diffStats.additions}</em>}
              {diffStats.deletions > 0 && <em className="del">-{diffStats.deletions}</em>}
            </span>
          )}
          {block.durationMs != null && (
            <span className="tool-duration" title={`Execution duration: ${fmtToolDuration(block.durationMs)}`}>
              {fmtToolDuration(block.durationMs)}
            </span>
          )}
          <span className="tool-status">{block.status}</span>
          <span className="tool-caret" aria-hidden="true">
            {open ? "▾" : "▸"}
          </span>
        </button>
        {filePath && onInspectFile && (
          <button
            type="button"
            className="tool-open-diff-btn"
            title={`Inspect ${filePath} in Split Studio`}
            onClick={(e) => {
              e.stopPropagation();
              onInspectFile(filePath);
            }}
          >
            <Icon name="diff" size={11} />
            <span>Diff</span>
          </button>
        )}
      </div>
      {block.policy && !isPlainAllow(block.policy) && <div className="tool-policy">policy: {block.policy}</div>}
      {block.reason && <div className="tool-reason">{block.reason}</div>}
      {swarmCards.length > 0 && <SwarmResultView cards={swarmCards} />}
      {showDiff && diff && <div className="tool-diff"><DiffLines text={diff} /></div>}
      {showBody ? (
        <div className="tool-output-wrap">
          {open ? (
            <pre className="tool-output full">{capped(body)}</pre>
          ) : (
            <pre className="tool-output">
              {capped(head)}
              {rest > 0 && <span className="tool-more">{`\n…${rest} more lines`}</span>}
            </pre>
          )}
          <CopyButton text={body} variant="tool" />
        </div>
      ) : null}
    </div>
  );
});

export default ToolBlock;
