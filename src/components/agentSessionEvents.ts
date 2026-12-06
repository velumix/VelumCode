/** Pure block reducers for the agent event stream, kept out of ChatView so they can be tested. */
import type { Block } from "./chatBlocks.ts";
import { boundedOutput } from "./chatText.ts";
import type { RecoverableRequest } from "../conversationUX";

/** A thinking block ends when the answer, a tool, or the turn's end arrives. */
export function closeReasoning(blocks: Block[], now = Date.now()): Block[] {
  return blocks.some((b) => b.kind === "reasoning" && b.open)
    ? blocks.map((b) => (b.kind === "reasoning" && b.open ? { ...b, open: false, durationMs: Math.max(0, now - b.startedAt) } : b))
    : blocks;
}

export interface StreamDelta {
  assistant: string;
  reasoning: [string, string][];
}

/** Merge one animation frame of streamed text into the transcript. */
export function applyStreamDelta(blocks: Block[], delta: StreamDelta, nextId: () => number, now = Date.now()): Block[] {
  let next = blocks;
  for (const [rid, text] of delta.reasoning) {
    const index = next.findIndex((b) => b.kind === "reasoning" && b.rid === rid);
    if (index < 0) {
      next = [...next, { id: nextId(), kind: "reasoning", rid, text, open: true, startedAt: now }];
    } else {
      const block = next[index];
      if (block.kind !== "reasoning") continue;
      const copy = next.slice();
      copy[index] = { ...block, text: block.text + text };
      next = copy;
    }
  }
  if (delta.assistant) {
    const prev = closeReasoning(next, now);
    const last = prev[prev.length - 1];
    if (last && last.kind === "assistant" && last.open) {
      next = [...prev.slice(0, -1), { ...last, text: last.text + delta.assistant }];
    } else {
      next = [...prev, { id: nextId(), kind: "assistant", text: delta.assistant, open: true }];
    }
  }
  return next;
}

export interface ToolInputPatch {
  input?: Record<string, unknown>;
  detail?: string;
  parent?: string;
}

export function applyToolInput(blocks: Block[], taskId: string, patch: ToolInputPatch): Block[] {
  return blocks.map((b) =>
    b.kind === "tool" && b.taskId === taskId
      ? { ...b, input: patch.input, detail: patch.detail ?? b.detail, parent: patch.parent ?? b.parent }
      : b,
  );
}

export function applyToolPolicy(blocks: Block[], taskId: string, policy: string): Block[] {
  return blocks.map((b) => (b.kind === "tool" && b.taskId === taskId ? { ...b, policy } : b));
}

export function appendToolOutput(blocks: Block[], taskId: string, text: string): Block[] {
  return blocks.map((b) => (b.kind === "tool" && b.taskId === taskId ? { ...b, output: boundedOutput(b.output + text) } : b));
}

export function finishTool(blocks: Block[], taskId: string, status: string, reason?: string, now = Date.now()): Block[] {
  return blocks.map((b) =>
    b.kind === "tool" && b.taskId === taskId
      ? { ...b, status, reason, durationMs: b.startedAt ? Math.max(1, now - b.startedAt) : b.durationMs }
      : b,
  );
}

export function startTool(
  blocks: Block[],
  tool: { taskId: string; name: string; detail?: string },
  nextId: () => number,
  now = Date.now(),
): Block[] {
  if (blocks.some((b) => b.kind === "tool" && b.taskId === tool.taskId)) return blocks;
  return [
    ...closeReasoning(blocks, now),
    { id: nextId(), kind: "tool", taskId: tool.taskId, name: tool.name, detail: tool.detail, status: "running", output: "", startedAt: now },
  ];
}

/** Attach a result to its tool block, or add a detached block when the start was missed. */
export function appendToolResult(blocks: Block[], taskId: string | undefined, callId: string | undefined, text: string, nextId: () => number): Block[] {
  if (taskId && blocks.some((b) => b.kind === "tool" && b.taskId === taskId)) {
    return blocks.map((b) =>
      b.kind === "tool" && b.taskId === taskId
        ? { ...b, result: boundedOutput(b.result ? `${b.result}\n${text}` : text) }
        : b,
    );
  }
  const id = nextId();
  return [
    ...blocks,
    { id, kind: "tool", taskId: taskId ?? `detached-${id}`, name: callId ?? "tool", status: "completed", output: "", result: text },
  ];
}

export interface TurnEnd {
  status: string;
  finalText?: string;
  needsFinal: boolean;
  reason?: string;
  recovery?: RecoverableRequest;
}

/** Close the turn: seal open blocks and surface failures as a notice. */
export function finishTurnBlocks(blocks: Block[], turn: TurnEnd, nextId: () => number, now = Date.now()): Block[] {
  const next: Block[] = closeReasoning(blocks, now).map((b) =>
    b.kind === "assistant" ? { ...b, open: false } : b.kind === "tool" && b.status === "running" ? { ...b, status: turn.status } : b,
  );
  if (turn.needsFinal && turn.finalText) next.push({ id: nextId(), kind: "assistant", text: turn.finalText, open: false });
  if (turn.status === "failed" || turn.status === "blocked" || turn.status === "cancelled") {
    return [
      ...next,
      {
        id: nextId(),
        kind: "notice",
        text: turn.status === "cancelled"
          ? `Stopped.${turn.reason ? ` ${turn.reason}` : ""}`
          : turn.reason || "The turn failed without an error description. Try again or check the terminal.",
        tone: turn.status === "cancelled" ? "info" : "error",
        recovery: turn.recovery,
      },
    ];
  }
  return next;
}
