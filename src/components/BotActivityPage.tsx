import { memo, type ReactNode } from "react";
import BotAvatar from "./BotAvatar";
import Markdown from "./Markdown";
import { when, type AutomationView, type BotProfile, type BotRun } from "../bots";
import { providerNames } from "../providers";
import { runLabel, runMinutes, tokenLabel } from "./botsFormat";

interface Props {
  jobs: AutomationView | null;
  profiles: BotProfile[];
  result?: BotRun;
  onSelectRun: (id: string) => void;
  renderInteractions?: (sessionId: string) => ReactNode;
}

/** Activity tab: the selected run's transcript, or the run history list. */
const BotActivityPage = memo(function BotActivityPage({ jobs, profiles, result, onSelectRun, renderInteractions }: Props) {
  if (result) {
    return (
      <article className="bot-run-detail">
        <button onClick={() => onSelectRun("")}>Back to activity</button>
        <h3>{result.task}</h3>
        <p>
          {result.workspace?.replace(/^\\\\\?\\/, "")}
          <br />
          {result.bot_name} · {providerNames[result.provider]} · {result.status} · {when(result.started_at)} · <strong>{runLabel(result)}</strong>
          {tokenLabel(result) && ` · ${tokenLabel(result)}`}
        </p>
        {result.detail && (
          <p className={result.status === "completed" || result.detail.startsWith("Waiting for your response.") ? "bot-help" : "bot-error"}>
            {result.detail}
          </p>
        )}
        <Markdown text={result.output || "No response text was recorded."} />
        {result.status === "running" && renderInteractions?.(result.session_id)}
      </article>
    );
  }
  if (!jobs) return <p role="status">Loading activity…</p>;
  return (
    <>
      {[...jobs.runs].reverse().map((run) => (
        <button className="bot-run-row" key={run.id} onClick={() => onSelectRun(run.id)}>
          <BotAvatar
            bot={
              profiles.find((p) => p.id === run.bot_id) || {
                name: run.bot_name,
                avatar: "",
                color: "#79a9ff",
              }
            }
            status={run.status === "running" ? "working" : run.status === "failed" || run.status === "cancelled" ? "error" : "idle"}
          />
          <span>
            <strong>{run.task}</strong>
            <small>
              {run.bot_name} · {providerNames[run.provider]} · {when(run.started_at)} · {runLabel(run)}
              {tokenLabel(run) && ` · ${tokenLabel(run)}`}
            </small>
            {run.max_minutes > 0 && (
              <span
                className={`bot-run-budget${runMinutes(run) >= run.max_minutes ? " critical" : runMinutes(run) >= run.max_minutes * 0.75 ? " warning" : ""}`}
                aria-hidden="true"
              >
                <span style={{ width: `${Math.min(100, (runMinutes(run) / run.max_minutes) * 100)}%` }} />
              </span>
            )}
          </span>
          <span className={`bot-run-status ${run.status}`}>
            {run.detail.startsWith("Waiting for your response.") ? "awaiting response" : run.status}
          </span>
        </button>
      ))}
      {!jobs.runs.length && (
        <div className="bot-empty">
          <h3>A clear record of the work.</h3>
          <p>Scheduled runs and handoffs appear here with their results. The most recent 100 runs are kept.</p>
        </div>
      )}
    </>
  );
});

export default BotActivityPage;
