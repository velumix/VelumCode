import { memo } from "react";
import Icon, { VelumMark } from "./Icon";
import BotAvatar, { type OrbStatus } from "./BotAvatar";
import { providerNames, type Provider } from "../providers";
import { getBotStarters } from "./chatBlocks";
import { projectName } from "../conversationUX";
import type { BotIdentity } from "../bots";

const QUICK_WORKFLOWS = [
  { label: "/review", prompt: "/review Inspect recent uncommitted changes for bugs, edge cases, and regressions." },
  { label: "/test", prompt: "/test Run the project test suite and fix any failures." },
  { label: "/swarm", prompt: "/swarm Split this task across parallel worker models via run_swarm and synthesize the results: " },
  { label: "/bug", prompt: "/bug Diagnose and fix the root cause of this issue: " },
];

/** The first-run welcome: identity, workspace chips and starter prompts. */
const ChatWelcome = memo(function ChatWelcome({
  bot,
  orbStatus,
  provider,
  model,
  workspace,
  gitChangedCount,
  swarmEnabled,
  swarmTargets,
  ready,
  running,
  applying,
  draftLength,
  onInsert,
  onOpenDiff,
}: {
  bot: BotIdentity | null;
  orbStatus: OrbStatus;
  provider: Provider;
  model?: string;
  workspace: string;
  gitChangedCount: number;
  swarmEnabled: boolean;
  swarmTargets: string[];
  ready: boolean;
  running: boolean;
  applying: boolean;
  draftLength: number;
  onInsert: (prompt: string) => void;
  onOpenDiff: () => void;
}) {
  return (
    <div className="chat-empty">
      <div className="welcome-mark">{bot ? <BotAvatar bot={bot} size={64} status={orbStatus} /> : <VelumMark size={64} status={orbStatus} />}</div>
      <div className="chat-empty-status">
        <span className="chat-empty-chip">
          <Icon name="chat" size={12} />
          <span>{providerNames[provider]} · {model || "Default model"}</span>
        </span>
        {workspace && (
          <span className="chat-empty-chip" title={workspace}>
            <Icon name="folder" size={12} />
            <span>{projectName(workspace)}</span>
          </span>
        )}
        {gitChangedCount > 0 && (
          <button type="button" className="chat-empty-chip clickable" onClick={onOpenDiff}>
            <Icon name="diff" size={12} />
            <span>{gitChangedCount} uncommitted</span>
          </button>
        )}
        {swarmEnabled && (
          <span className="chat-empty-chip accent">
            <Icon name="layers" size={12} />
            <span>Swarm · {swarmTargets.length} targets</span>
          </span>
        )}
      </div>
      <span className="welcome-eyebrow">From an idea to something real</span>
      <h2>{bot ? `${bot.name}, ready to help.` : "What are we building?"}</h2>
      <p>Describe what you want to make. Or choose a starting point and make the prompt your own.</p>
      <div className="chat-starters">
        {getBotStarters(bot).map((starter) => (
          <button
            key={starter.label}
            type="button"
            className="starter-btn"
            disabled={!ready || running || applying || (draftLength ? draftLength + 2 + starter.prompt.length : starter.prompt.length) > 64000}
            onClick={() => onInsert(starter.prompt)}
          >
            <span className="starter-icon"><Icon name={starter.icon} size={21} /></span>
            <strong>{starter.label}</strong>
            <span>{starter.description}</span>
            <Icon name="arrow" className="starter-arrow" size={15} />
          </button>
        ))}
      </div>
      {!bot && (
        <div className="chat-quick-workflows">
          <span className="chat-quick-label">Quick start:</span>
          {QUICK_WORKFLOWS.map((workflow) => (
            <button
              key={workflow.label}
              type="button"
              className="chat-workflow-chip"
              disabled={!ready || running || applying}
              onClick={() => onInsert(workflow.prompt)}
            >
              {workflow.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

export default ChatWelcome;
