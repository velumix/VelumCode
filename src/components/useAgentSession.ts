import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { readDraft } from "../desktopHistory";
import type { Provider, RunOptions } from "../providers";
import type { BotIdentity } from "../bots";
import { emptyQueue, type MessageQueue as Queue } from "../messageQueue";
import { mergeUsage, parseRateLimits, type RateLimits, type UsageSnapshot } from "../usage";
import { progressMessage, type ProviderProgress } from "../providerProgress";
import { friendlyTool, recoverableRequest } from "../conversationUX";
import { ClientMeasurement, type HostMeasurement } from "../turnMeasurement";
import type { Block } from "./chatBlocks";
import { asString } from "./chatText";
import {
  appendToolOutput,
  appendToolResult,
  applyStreamDelta,
  applyToolInput,
  applyToolPolicy,
  finishTool,
  finishTurnBlocks,
  startTool,
} from "./agentSessionEvents";

export type AgentStatus = (
  | { kind: "starting" }
  | { kind: "idle" }
  | { kind: "running"; detail?: string }
  | { kind: "done" }
  | { kind: "error"; message: string }) & { queued?: number; queuePaused?: boolean };

export interface TodoEntry {
  text: string;
  status: string;
}

interface AgentEventEnvelope {
  id: string;
  seq?: number;
  event: { kind: string; [key: string]: unknown };
}

interface NewInfo {
  live?: { revision: number; running: boolean; yolo: boolean; terminal: boolean; skill_ids?: string[]; queue: Queue } | null;
  id: string;
  session_id: string;
  skill_ids?: string[];
  workspace: string;
  workspace_notice?: string | null;
  restored?: AgentEventEnvelope["event"][];
  truncated?: boolean;
}

type Setter<T> = Dispatch<SetStateAction<T>>;

/** State owned by ChatView that the agent session lifecycle writes to. */
export interface AgentSessionState {
  setInitializing: Setter<boolean>;
  setBlocks: Setter<Block[]>;
  setCorrection: Setter<{ id: number; answer: string } | null>;
  setTodos: Setter<TodoEntry[]>;
  setInput: Setter<string>;
  setRunning: Setter<boolean>;
  setQueue: Setter<Queue>;
  setHistIdx: Setter<number | null>;
  setShowLatest: Setter<boolean>;
  setMemoryUsage: Setter<{ titles: string[]; reasons: string[]; bytes: number } | null>;
  setPackUsage: Setter<{ hash: string; bytes: number; files: number; cached: boolean } | null>;
  setUsage: Setter<UsageSnapshot>;
  setLimits: Setter<RateLimits | null>;
  setActivity: Setter<string>;
  setProviderProgress: Setter<ProviderProgress | null>;
  setReady: Setter<boolean>;
  setBot: Setter<BotIdentity | null>;
  setTurnEpoch: Setter<number>;
  setAttachedTerminal: Setter<boolean>;
  setYolo: Setter<boolean>;
  setEffective: Setter<string>;
  setWorkspaceNotice: Setter<string | null>;
  setDraft: Setter<string>;
}

/** Refs shared between ChatView's composer/send path and the session lifecycle. */
export interface AgentSessionRefs {
  workspaceDraftRevision: RefObject<number>;
  identityRef: RefObject<{ workspace: string | null; sessionKey: number }>;
  nativeIdRef: RefObject<string | null>;
  idRef: RefObject<number>;
  runningRef: RefObject<boolean>;
  queueRef: RefObject<Queue>;
  assistantSeenRef: RefObject<boolean>;
  turnPromptRef: RefObject<string>;
  optimisticPromptRef: RefObject<{ prompt: string; blockId: number } | null>;
  historyRef: RefObject<string[]>;
  stickRef: RefObject<boolean>;
  clientMeasurementRef: RefObject<ClientMeasurement>;
  titleAssignedRef: RefObject<boolean>;
  turnStartRef: RefObject<number>;
  destroyRef: RefObject<Promise<unknown>>;
  lastStatusRef: RefObject<AgentStatus>;
  yoloRef: RefObject<boolean>;
}

export interface AgentSessionDeps {
  sessionId: string;
  sessionKey: number;
  workspace: string | null;
  retry: number;
  provider: Provider;
  botId?: string;
  taskId?: string;
  optionsRef: RefObject<RunOptions>;
  skillIdsRef: RefObject<string[]>;
  setStatus: (status: AgentStatus) => void;
  onWorkspace: (sessionId: string, workspace: string) => void;
  onTitle: (sessionId: string, title: string) => void;
  onSkillsChange: (ids: string[]) => void;
  state: AgentSessionState;
  refs: AgentSessionRefs;
}

/**
 * Owns the lifetime of one native agent session for a chat tab: subscribes to
 * agent events, hydrates restored history, applies live events, and destroys
 * the session on unmount or restart.
 */
export function useAgentSession(deps: AgentSessionDeps) {
  const { sessionId, sessionKey, workspace, retry, provider, botId, taskId } = deps;
  const { optionsRef, skillIdsRef, setStatus, onWorkspace, onTitle, onSkillsChange } = deps;
  const {
    setInitializing, setBlocks, setCorrection, setTodos, setInput, setRunning, setQueue,
    setHistIdx, setShowLatest, setMemoryUsage, setPackUsage, setUsage, setLimits, setActivity,
    setProviderProgress, setReady, setBot, setTurnEpoch, setAttachedTerminal, setYolo,
    setEffective, setWorkspaceNotice, setDraft,
  } = deps.state;
  const {
    workspaceDraftRevision, identityRef, nativeIdRef, idRef, runningRef, queueRef,
    assistantSeenRef, turnPromptRef, optimisticPromptRef, historyRef, stickRef,
    clientMeasurementRef, titleAssignedRef, turnStartRef, destroyRef, lastStatusRef, yoloRef,
  } = deps.refs;

  // Mount: subscribe, then register the agent session. Unmount: stop the
  // turn (via destroy) and drop the subscription.
  useEffect(() => {
    let disposed = false;
    const draftRevision = workspaceDraftRevision.current;
    setInitializing(true);
    let unlisten: (() => void) | undefined;
    // Fresh sessions get a new identity. On reload agent_new can return the
    // existing live owner, whose numbered events are reconciled below.
    let nativeId = `${sessionId}-agent-${crypto.randomUUID()}`;
    let hydrating = true;
    const buffered: AgentEventEnvelope[] = [];
    const explicitRestart = identityRef.current.sessionKey !== sessionKey;
    const restarting = identityRef.current.workspace !== workspace || explicitRestart;
    identityRef.current = { workspace, sessionKey };
    let replaying = false;
    nativeIdRef.current = null;
    idRef.current = 0;
    setBlocks([]);
    setCorrection(null);
    setTodos([]);
    // Choosing a usable project is a recovery step; keep the unsent prompt.
    setInput(explicitRestart ? "" : readDraft(sessionId));
    setRunning(false);
    queueRef.current = emptyQueue();
    setQueue(queueRef.current);
    runningRef.current = false;
    assistantSeenRef.current = false;
    turnPromptRef.current = '';
    optimisticPromptRef.current = null;
    historyRef.current = [];
    setHistIdx(null);
    stickRef.current = true;
    setShowLatest(false);
    setMemoryUsage(null);
    setUsage({});
    setLimits(null);
    clientMeasurementRef.current.reset();
    titleAssignedRef.current = false;
    setActivity("");
    setProviderProgress(null);
    setReady(false);
    setStatus({ kind: "starting" });

    // A thinking block ends when the answer, a tool, or the turn's end arrives.
    // (See closeReasoning in agentSessionEvents.)

    // Candidate B: streaming is coalesced per animation frame (~16ms) and
    // the open block renders as plain text (see below), so no markdown
    // re-parse happens until the block closes. Any non-delta event flushes
    // the buffer first, so ordering is preserved.
    const streamBuf = { assistant: "", reasoning: new Map<string, string>(), timer: 0 };
    const flushStream = () => {
      if (streamBuf.timer) {
        window.cancelAnimationFrame(streamBuf.timer);
        streamBuf.timer = 0;
      }
      const assistant = streamBuf.assistant;
      const reasoning = [...streamBuf.reasoning.entries()];
      streamBuf.assistant = "";
      streamBuf.reasoning.clear();
      if (!assistant && reasoning.length === 0) return;
      setBlocks((current) => applyStreamDelta(current, { assistant, reasoning }, () => ++idRef.current));
    };
    const scheduleStreamFlush = () => {
      if (!streamBuf.timer) streamBuf.timer = window.requestAnimationFrame(flushStream);
    };

    const applyEvent = (envelope: AgentEventEnvelope) => {
      if (disposed || envelope.id !== nativeId) return;
      const e = envelope.event;
      if (e.kind !== "assistant_delta" && e.kind !== "reasoning") flushStream();
      switch (e.kind) {
        case "reasoning": {
          const rid = asString(e.id) ?? "reasoning";
          const text = asString(e.text) ?? "";
          if (!text) break;
          if (runningRef.current) {
            setProviderProgress(null);
            setActivity("Thinking…");
            setStatus({ kind: "running", detail: "Thinking…" });
          }
          streamBuf.reasoning.set(rid, (streamBuf.reasoning.get(rid) ?? "") + text);
          scheduleStreamFlush();
          break;
        }
        case "tool_input": {
          const taskId = asString(e.task_id);
          if (!taskId) break;
          const input = e.input && typeof e.input === "object" && !Array.isArray(e.input) ? (e.input as Record<string, unknown>) : undefined;
          const detail = asString(e.detail);
          const parent = asString(e.parent);
          setBlocks((prev) => applyToolInput(prev, taskId, { input, detail, parent }));
          break;
        }
        case "rate_limit": {
          const next = parseRateLimits(e);
          if (next) {
            setLimits(next);
            try { localStorage.setItem(`velum-limits-${provider}`, JSON.stringify(next)); } catch { /* Preferences are optional. */ }
          }
          break;
        }
        case 'queue_state': {
          const next = e.queue as unknown as Queue;
          queueRef.current = next; setQueue(next);
          if (typeof e.running === 'boolean') {
            runningRef.current = e.running; setRunning(e.running);
          }
          const previous = lastStatusRef.current;
          setStatus(e.running ? { kind: 'running', detail: previous.kind === 'running' ? previous.detail : undefined }
            : previous.kind === 'error' || previous.kind === 'done' ? previous : { kind: 'idle' });
          break;
        }
        case "turn_metrics": clientMeasurementRef.current.observe(e.measurement as unknown as HostMeasurement); break;
        case "usage": setUsage(previous => mergeUsage(previous, e)); break;
        case "usage_reset": clientMeasurementRef.current.reset(); setUsage({}); setMemoryUsage(null); setProviderProgress(null); break;
        case "memory_context": setMemoryUsage({titles:Array.isArray(e.titles)?e.titles as string[]:[],reasons:Array.isArray(e.reasons)?e.reasons as string[]:[],bytes:typeof e.bytes==="number"?e.bytes:0}); break;
        case "context_pack": setPackUsage({hash:typeof e.hash==="string"?e.hash:"",bytes:typeof e.bytes==="number"?e.bytes:0,files:typeof e.files==="number"?e.files:0,cached:e.cached===true}); break;
        case "turn_start": {
          clientMeasurementRef.current.start(replaying);
          turnStartRef.current = performance.now();
          setTurnEpoch(previous => previous + 1);
          setProviderProgress(null);
          setUsage(previous => ({ ...previous, turn: null }));
          setMemoryUsage(null);
          const prompt = asString(e.prompt) ?? "";
          turnPromptRef.current = prompt;
          if (!e.remote && !e.queued && !replaying && optimisticPromptRef.current?.prompt === prompt) {
            optimisticPromptRef.current = null;
            break;
          }
          assistantSeenRef.current = false;
          runningRef.current = true;
          turnStartRef.current = performance.now();
          setTurnEpoch(previous => previous + 1);
          setRunning(true);
          const detail = e.queued ? 'Starting queued message' : e.remote ? 'Sent from your phone' : 'Starting response';
          setActivity(detail);
          setStatus({ kind: "running", detail });
          if (!titleAssignedRef.current) {
            titleAssignedRef.current = true;
            onTitle(sessionId, prompt.replace(/\s+/g, " ").slice(0, 48));
          }
          historyRef.current = [...historyRef.current.slice(-49), prompt];
          setBlocks((prev) => [...prev, { id: ++idRef.current, kind: "user", text: prompt }]);
          break;
        }
        case "user_message":
          // Local echo already shows the sent prompt; the stream copy would duplicate it.
          break;
        case "assistant_delta": {
          const text = asString(e.text) ?? "";
          if (!text) break;
          if (runningRef.current) {
            setProviderProgress(null);
            setActivity('Responding…');
            setStatus({ kind: 'running', detail: 'Responding…' });
          }
          assistantSeenRef.current = true;
          streamBuf.assistant += text;
          scheduleStreamFlush();
          break;
        }
        case "turn_end": {
          if (!replaying) clientMeasurementRef.current.finish();
          setProviderProgress(null);
          const status = asString(e.status) ?? "completed";
          const reason = asString(e.reason);
          const finalText = asString(e.text);
          const needsFinal = !assistantSeenRef.current && !!finalText;
          const recovery = recoverableRequest(status, turnPromptRef.current);
          setBlocks((prev) => finishTurnBlocks(prev, { status, finalText, needsFinal, reason, recovery }, () => ++idRef.current));
          setRunning(false);
          runningRef.current = false;
          setActivity("");
          setStatus(status === "completed" ? { kind: "done" } : status === "failed" || status === "blocked"
            ? { kind: "error", message: reason || "Turn failed" } : { kind: "idle" });
          break;
        }
        case "tool_start": {
          const taskId = asString(e.task_id);
          const name = asString(e.name) ?? "tool";
          const detail = asString((e as any).detail);
          if (!taskId) break;
          if (runningRef.current) {
            setProviderProgress(null);
            const liveMsg = detail ? `${friendlyTool(name)}: ${detail}` : `Running ${friendlyTool(name)}…`;
            setActivity(liveMsg);
            setStatus({ kind: 'running', detail: liveMsg });
          }
          setBlocks((prev) => startTool(prev, { taskId, name, detail }, () => ++idRef.current));
          break;
        }
        case "tool_policy": {
          const taskId = asString(e.task_id);
          const decision = asString(e.decision) ?? "";
          if (!taskId || !decision) break;
          setBlocks((prev) => applyToolPolicy(prev, taskId, decision));
          break;
        }
        case "tool_delta": {
          const taskId = asString(e.task_id);
          const text = asString(e.text) ?? "";
          if (!taskId || !text) break;
          setBlocks((prev) => appendToolOutput(prev, taskId, text));
          break;
        }
        case "tool_end": {
          const taskId = asString(e.task_id);
          const status = asString(e.status) ?? "completed";
          const reason = asString(e.reason);
          if (!taskId) break;
          setBlocks((prev) => finishTool(prev, taskId, status, reason));
          break;
        }
        case "tool_result": {
          const text = asString(e.text) ?? "";
          if (!text) break;
          const taskId = asString(e.task_id);
          const callId = asString(e.call_id);
          setBlocks((prev) => appendToolResult(prev, taskId, callId, text, () => ++idRef.current));
          break;
        }
        case "bot_identity": { setBot(e.bot as unknown as BotIdentity); break; }
        case "todos": {
          const items = Array.isArray(e.items) ? (e.items as TodoEntry[]) : [];
          setTodos(items.filter((t) => t && typeof t.text === "string"));
          break;
        }
        case "approval": {
          const summary = asString(e.summary) ?? "approval requested";
          const tool = asString(e.tool);
          const status = asString(e.status) ?? "requested";
          setBlocks((prev) => [...prev, { id: ++idRef.current, kind: "approval", tool, summary, status }]);
          break;
        }
        case "notice": {
          const text = asString(e.text) ?? "";
          if (text) {
            setBlocks((prev) => [...prev, { id: ++idRef.current, kind: "notice", text, tone: "info" }]);
          }
          break;
        }
        case "provider_progress": {
          if (!runningRef.current) break;
          const progress = e.progress as unknown as ProviderProgress;
          setProviderProgress(progress);
          setActivity(progressMessage(progress, provider));
          setStatus({ kind: "running", detail: progressMessage(progress, provider) });
          break;
        }
        case "activity": {
          // Fleeting progress detail for the running indicator. Guarded by
          // the live running flag so a late duplicate can never flip an
          // idle tab back to running.
          if (!runningRef.current) break;
          const text = asString(e.text) ?? "";
          if (!text) break;
          setActivity(text);
          setStatus({ kind: "running", detail: text });
          break;
        }
        default:
          break;
      }
    };

    const setup = (async () => {
      try {
        await destroyRef.current;
        if (disposed) return;
        unlisten = await listen<AgentEventEnvelope>("agent-event", (e) => {
          if (hydrating) { buffered.push(e.payload); if (buffered.length > 8000) buffered.shift(); }
          else applyEvent(e.payload);
        });
        // The listener above filters by session id; register after attaching
        // so no event from our own session can slip past.
        if (disposed) return;
        const info = await invoke<NewInfo>("agent_new", { id: nativeId, workspace, tabId: sessionId, provider, options: optionsRef.current, resume: !restarting, botId:botId||null,taskId:taskId||null,skillIds:skillIdsRef.current });
        nativeId = info.id || nativeId;
        if (!disposed) {
          replaying = true;
          if (info.truncated) applyEvent({ id: nativeId, event: { kind: "notice", text: "Earlier display history was trimmed to keep recovery fast. The provider’s saved conversation is still used when continuing." } });
          for (const event of info.restored || []) applyEvent({ id: nativeId, event });
          if (info.live) applyEvent({id:nativeId,event:{kind:'queue_state',queue:info.live.queue,running:info.live.running}});
          replaying = false;
          hydrating = false;
          for (const envelope of buffered) if (!info.live || (envelope.seq ?? Infinity) > info.live.revision) applyEvent(envelope);
          buffered.length = 0;
          nativeIdRef.current = nativeId;
          setAttachedTerminal(!!info.live?.terminal);
          if (info.live) { yoloRef.current = info.live.yolo; setYolo(info.live.yolo); }
          // Adopt the native selection (bot defaults on a fresh session, the
          // live selection after a WebView reload) so the picker shows truth.
          if (Array.isArray(info.skill_ids) && JSON.stringify(info.skill_ids) !== JSON.stringify(skillIdsRef.current)) onSkillsChange(info.skill_ids);
          else await invoke('agent_set_permissions', {id:nativeId,yolo:yoloRef.current});
          if (disposed) return;
          setEffective(info.workspace);
          setWorkspaceNotice(info.workspace_notice || null);
          // A late registration must not replace a path the user just typed
          // or selected while the provider was starting.
          if (workspaceDraftRevision.current === draftRevision) setDraft(info.workspace);
          setReady(true);
          // Replay already established the last turn's outcome. Keep failed
          // and completed states visible when reopening a conversation.
          if (lastStatusRef.current.kind === 'starting') setStatus({ kind: "idle" });
          onWorkspace(sessionId, info.workspace);
        }
      } catch (err) {
        if (!disposed) {
          const message = err instanceof Error ? err.message : String(err);
          setStatus({ kind: "error", message });
          setBlocks((prev) => [...prev, { id: ++idRef.current, kind: "notice", text: message, tone: "error" }]);
        }
      } finally {
        if (!disposed) setInitializing(false);
      }
    })();

    return () => {
      disposed = true;
      nativeIdRef.current = null;
      unlisten?.();
      destroyRef.current = setup.then(async () => {
        unlisten?.();
        await invoke("agent_destroy", { id: nativeId });
      }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sessionKey, workspace, retry, provider,botId,taskId]);
}
