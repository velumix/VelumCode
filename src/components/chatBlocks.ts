/** Pure conversation-block types and helpers shared by ChatView and its subcomponents. */
import { parseJsonSafe } from "./chatText.ts";
import type { RecoverableRequest } from "../conversationUX";
import type { BotIdentity } from "../bots";
import type { IconName } from "./Icon";

export interface ChatAttachmentPreview {
  name: string;
  path?: string;
  dataUrl?: string;
}

export type Block =
  | { id: number; kind: "user"; text: string; notSent?: boolean; attachments?: ChatAttachmentPreview[] }
  | { id: number; kind: "assistant"; text: string; open: boolean }
  | {
      id: number;
      kind: "tool";
      taskId: string;
      name: string;
      detail?: string;
      status: string;
      policy?: string;
      output: string;
      result?: string;
      reason?: string;
      startedAt?: number;
      durationMs?: number;
      /** Structured provider input, when reported (Claude Code). */
      input?: Record<string, unknown>;
      /** The subagent call that issued this tool, if any. */
      parent?: string;
    }
  /** One thinking block. `open` while it streams; empty text means the
      provider kept its reasoning private. */
  | { id: number; kind: "reasoning"; rid: string; text: string; open: boolean; startedAt: number; durationMs?: number }
  | { id: number; kind: "notice"; text: string; tone: "info" | "error"; recovery?: RecoverableRequest }
  | { id: number; kind: "approval"; tool?: string; summary: string; status: string };

/** Block kinds that fold into one expandable activity group. */
export const GROUPED_KINDS = ["tool", "reasoning"] as const;

export const MUTATING_FILE_TOOLS = new Set([
  "Edit",
  "Write",
  "edit_file",
  "write_file",
  "delete_file",
  "NotebookEdit",
  "apply_patch",
]);
export const STRUCTURED_FILE_TOOLS = new Set([
  ...MUTATING_FILE_TOOLS,
  "Read",
  "read_file",
  "inspect_file",
  "git_diff",
  "workspace_read_file",
]);

export function turnTouchedFiles(blocks: Block[], assistantId: number): string[] {
  const idx = blocks.findIndex((b) => b.id === assistantId);
  if (idx === -1) return [];
  let startIdx = idx - 1;
  while (startIdx >= 0 && blocks[startIdx]?.kind !== "user") {
    startIdx--;
  }
  const structuredMutated = new Set<string>();
  const structuredAny = new Set<string>();
  for (let i = Math.max(0, startIdx); i < idx; i++) {
    const b = blocks[i];
    if (b && b.kind === "tool") {
      const p = b.input?.file_path ?? b.input?.notebook_path ?? b.input?.path ?? b.input?.Path;
      if (typeof p === "string" && p.trim() && STRUCTURED_FILE_TOOLS.has(b.name)) {
        const clean = p.trim();
        structuredAny.add(clean);
        if (MUTATING_FILE_TOOLS.has(b.name)) {
          structuredMutated.add(clean);
        }
      }
    }
  }
  if (structuredMutated.size > 0) return Array.from(structuredMutated).slice(0, 4);
  if (structuredAny.size > 0) return Array.from(structuredAny).slice(0, 4);

  const fallback = new Set<string>();
  for (let i = Math.max(0, startIdx); i < idx; i++) {
    const b = blocks[i];
    if (b && b.kind === "tool") {
      const toolText = `${b.detail || ""} ${b.output}`;
      const matches = toolText.match(/[a-zA-Z0-9_\-./\\]+\.[a-zA-Z]{1,6}/g);
      if (matches) {
        for (const m of matches) {
          if (!m.includes("http") && !m.startsWith("//") && !m.endsWith(".jsonl")) {
            fallback.add(m.trim());
          }
        }
      }
    }
  }
  return Array.from(fallback).slice(0, 4);
}

export function extractToolFilePath(block: Extract<Block, { kind: "tool" }>): string | undefined {
  const fromInput = block.input?.file_path ?? block.input?.notebook_path ?? block.input?.path ?? block.input?.Path;
  if (typeof fromInput === "string" && fromInput.trim()) return fromInput.trim();
  if (STRUCTURED_FILE_TOOLS.has(block.name) && block.detail) {
    const d = block.detail.trim();
    if (d && !/[\r\n]/.test(d) && !/^(git|npm|cargo|rokit|lune)\s+/i.test(d) && (d.includes("/") || d.includes("\\") || /\.[a-z0-9]{1,8}$/i.test(d))) {
      return d;
    }
  }
  return undefined;
}

export const SWARM_TOOL_NAMES = new Set([
  "run_swarm",
  "delegate_task",
  "swarm_board",
  "list_swarm_providers",
  "swarm_run",
  "swarm_delegate_task",
  "swarm_list_providers",
]);

export interface ParsedSwarmCard {
  name: string;
  provider: string;
  model?: string;
  status: string;
  elapsedSec?: number;
  summary: string;
}

export function extractSwarmCards(toolName: string, body: string): ParsedSwarmCard[] {
  if (!SWARM_TOOL_NAMES.has(toolName) || !body.trim()) return [];
  const obj = parseJsonSafe(body);
  if (!obj) return [];
  const rawList = Array.isArray(obj.workers)
    ? obj.workers
    : Array.isArray(obj.posts)
      ? obj.posts
      : null;
  if (rawList) {
    return rawList
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .slice(0, 8)
      .map((w, idx) => ({
        name: String(w.name || w.author || `Worker ${idx + 1}`),
        provider: String(w.provider || "worker"),
        model: typeof w.model === "string" ? w.model : undefined,
        status: String(w.status || (w.ok === false ? "failed" : "completed")),
        elapsedSec: typeof w.elapsed_sec === "number" ? w.elapsed_sec : undefined,
        summary: String(w.response || w.content || w.error || w.preview || "").trim().slice(0, 320),
      }));
  }
  if (toolName.includes("delegate") && (typeof obj.provider === "string" || typeof obj.response === "string")) {
    return [
      {
        name: String(obj.worker || obj.bot || "Delegate"),
        provider: String(obj.provider || "worker"),
        model: typeof obj.model === "string" ? obj.model : undefined,
        status: String(obj.status || (obj.ok === false ? "failed" : "completed")),
        elapsedSec: typeof obj.elapsed_sec === "number" ? obj.elapsed_sec : undefined,
        summary: String(obj.response || obj.output || obj.error || "").trim().slice(0, 320),
      },
    ];
  }
  return [];
}

export const STARTERS: { label: string; description: string; icon: IconName; prompt: string }[] = [
  {
    label: "Build something",
    description: "Turn an idea into a first version",
    icon: "plus",
    prompt: "Help me build a new feature. Here's the idea: ",
  },
  {
    label: "Improve what's here",
    description: "Fix a bug or refine an experience",
    icon: "edit",
    prompt: "I'd like to improve this project. Here's what should change: ",
  },
  {
    label: "Understand a project",
    description: "Find a clear starting point",
    icon: "folder",
    prompt: "Help me understand this project. Map the main pieces and suggest a good place to start.",
  },
];

export function getBotStarters(bot: BotIdentity | null): { label: string; description: string; icon: IconName; prompt: string }[] {
  if (!bot) return STARTERS;
  const name = (bot.name || "").toLowerCase();
  const role = (bot.role || "").toLowerCase();

  if (name.includes("reviewer") || role.includes("review")) {
    return [
      {
        label: "Review Git diff",
        description: "Inspect uncommitted changes for defects and edge cases",
        icon: "diff",
        prompt: "/review Review the uncommitted git changes and diff in this project. Inspect carefully for potential bugs, security risks, and edge cases.",
      },
      {
        label: "Verify test coverage",
        description: "Run existing test suite and check for uncovered paths",
        icon: "shield",
        prompt: "/test Run the test suite and verify test coverage for recent changes. Report any untested code or edge cases.",
      },
      {
        label: "Audit error handling",
        description: "Check boundary cases, error recovery, and failure modes",
        icon: "bug",
        prompt: "Audit error handling, invalid input validation, and boundary conditions across recently modified files.",
      },
      {
        label: "Summarize changes",
        description: "Generate concise bulleted summary of recent work",
        icon: "memory",
        prompt: "/diff Summarize all recent modifications, additions, and deletions with clear bullet points.",
      },
    ];
  }

  if (name.includes("builder") || role.includes("build") || role.includes("implementation")) {
    return [
      {
        label: "Implement next feature",
        description: "Scaffold, implement, and verify a new capability",
        icon: "plus",
        prompt: "Help me implement the next feature. Here are the requirements: ",
      },
      {
        label: "Run tests & fix failures",
        description: "Execute test suite and fix any broken tests cleanly",
        icon: "check",
        prompt: "/test Run tests for this project and fix any errors or failures cleanly.",
      },
      {
        label: "Refactor component",
        description: "Improve modularity, type safety, and code structure",
        icon: "code",
        prompt: "/refactor Refactor this component to improve clarity, maintainability, and test coverage.",
      },
      {
        label: "Fix issue / bug",
        description: "Investigate and resolve a bug or error",
        icon: "bug",
        prompt: "/fix Investigate and fix the issue in this project. Explain the cause and provide a clean fix.",
      },
    ];
  }

  if (name.includes("researcher") || role.includes("research") || role.includes("investigation")) {
    return [
      {
        label: "Explain architecture",
        description: "Map codebase structure, modules, and data flow",
        icon: "search",
        prompt: "/explain Explain how this project is structured, including main entry points, data flow, and key design decisions.",
      },
      {
        label: "Investigate issue & plan",
        description: "Trace root cause and draft a concrete action plan",
        icon: "bug",
        prompt: "Investigate this issue, identify root causes, and propose a concrete step-by-step resolution plan: ",
      },
      {
        label: "Generate documentation",
        description: "Write clear docstrings, types, and architecture notes",
        icon: "memory",
        prompt: "/doc Add clear documentation, type annotations, and helpful comments explaining recent components.",
      },
      {
        label: "Explore dependencies",
        description: "Review external libraries, licenses, and security notes",
        icon: "shield",
        prompt: "Review the dependencies and external libraries used in this project, noting any risks or upgrade suggestions.",
      },
    ];
  }

  return [
    {
      label: `Work with ${bot.name}`,
      description: bot.role || "Collaborate on your next task",
      icon: "sparkles",
      prompt: `Hello ${bot.name}. Let's work on: `,
    },
    ...STARTERS.slice(0, 3),
  ];
}
