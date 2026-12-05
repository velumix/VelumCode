#!/usr/bin/env node
// Velum Code bridge for SubQ (Subquadratic) — an API-only provider spoken to
// as a local CLI. Emits the same NDJSON event shapes as `opencode run
// --format json` so Velum's runner, usage accounting and history need no
// SubQ-specific stream code.
//
// Usage:
//   subq --version
//   subq models
//   subq run --format json [--model <id>] [--session <ses_id>]
//            [--effort low|high|max] [--auto]
// The prompt arrives on stdin (Velum stages it as a file). Conversation
// history is kept locally per session id; SubQ itself is stateless on the
// Chat Completions endpoint this bridge uses.
//
// API key resolution order: $SUBQ_API_KEY, then $VELUM_SUBQ_KEY_FILE
// (JSON {"api_key": "..."} written by Velum Settings), then ~/.subq/config.json.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const VERSION = "subq-bridge 1.0.0";
const BASE_URL = (process.env.SUBQ_BASE_URL || "https://api.subq.ai/v1").replace(/\/$/, "");
const MODELS = [
  { id: "subq-savant-1.4", label: "SubQ Savant 1.4" },
  { id: "subq-savant-latest", label: "SubQ Savant (latest)" },
];
const EFFORTS = ["low", "high", "max"];
const MAX_HISTORY_MESSAGES = 40;

function emit(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function fail(sessionID, message) {
  emit({ type: "error", sessionID, error: { message: `SubQ: ${message}` } });
  process.exit(0);
}

function apiKey() {
  if (process.env.SUBQ_API_KEY && process.env.SUBQ_API_KEY.trim()) {
    return process.env.SUBQ_API_KEY.trim();
  }
  const files = [];
  if (process.env.VELUM_SUBQ_KEY_FILE) files.push(process.env.VELUM_SUBQ_KEY_FILE);
  files.push(join(homedir(), ".subq", "config.json"));
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      const key = parsed.api_key || parsed.apiKey;
      if (typeof key === "string" && key.trim()) return key.trim();
    } catch {
      // Missing/unreadable key files fall through to the error below.
    }
  }
  return "";
}

function sessionDir() {
  const dir = process.env.SUBQ_BRIDGE_HOME || join(homedir(), ".local", "share", "subq-bridge", "sessions");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function sessionFile(sessionID) {
  const safe = createHash("sha256").update(sessionID).digest("hex").slice(0, 32);
  return join(sessionDir(), `${safe}.json`);
}

function loadHistory(sessionID) {
  try {
    const parsed = JSON.parse(readFileSync(sessionFile(sessionID), "utf8"));
    if (Array.isArray(parsed.messages)) {
      return parsed.messages.filter(
        (m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string",
      );
    }
  } catch {
    // A new or corrupt session starts empty.
  }
  return [];
}

function saveHistory(sessionID, messages) {
  const file = sessionFile(sessionID);
  const trimmed = messages.slice(-MAX_HISTORY_MESSAGES);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ messages: trimmed }));
  renameSync(temp, file);
}

function parseArgs(argv) {
  const args = { model: "subq-savant-1.4", session: "", effort: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--model") args.model = argv[++i] || args.model;
    else if (arg === "--session") args.session = argv[++i] || "";
    else if (arg === "--effort") args.effort = argv[++i] || "";
    // --format json, --auto and unknown flags are accepted for CLI parity.
  }
  return args;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function run(argv) {
  const args = parseArgs(argv);
  const sessionID = args.session || `ses_subq${Date.now().toString(36)}`;
  const key = apiKey();
  if (!key) {
    fail(sessionID, "API key missing. Add it under SubQ in Velum's provider settings, or set SUBQ_API_KEY.");
  }
  const prompt = (await readStdin()).trim();
  if (!prompt) fail(sessionID, "empty prompt.");

  const messages = loadHistory(sessionID);
  messages.push({ role: "user", content: prompt });

  emit({ type: "step_start", sessionID, part: { id: "step-1" } });

  const body = {
    model: args.model || "subq-savant-1.4",
    messages,
    stream: true,
    // Ask for the trailing usage chunk; without it a streamed reply carries
    // no token counts and Velum's accounting silently records zero.
    stream_options: { include_usage: true },
    // Savant rejects any temperature other than 1; omit it entirely.
  };
  if (EFFORTS.includes(args.effort)) body.reasoning_effort = args.effort;

  let response;
  try {
    response = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(900_000),
    });
  } catch (error) {
    fail(sessionID, `request failed: ${error.message}`);
  }
  if (!response.ok || !response.body) {
    let detail = `HTTP ${response.status}`;
    try {
      const parsed = await response.json();
      detail = parsed?.error?.message || parsed?.message || detail;
    } catch {
      // Keep the status-only detail.
    }
    if (response.status === 401) detail = "API key rejected (401). Check the key in Velum's SubQ settings.";
    if (response.status === 402) detail = "insufficient SubQ balance (402). Add funds at console.subq.ai.";
    fail(sessionID, detail);
  }

  const partId = `msg-${Date.now().toString(36)}`;
  let full = "";
  let usage = null;
  let finishReason = "stop";
  let sawDone = false;
  let streamError = "";
  const decoder = new TextDecoder();
  let buffer = "";
  const handleData = (data) => {
    if (data === "[DONE]") {
      sawDone = true;
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk.error) {
      streamError = chunk.error.message || chunk.error.code || "stream error";
      return;
    }
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta?.content;
    if (typeof delta === "string" && delta) {
      full += delta;
      // Velum appends by diffing cumulative text per part id.
      emit({ type: "text", sessionID, part: { id: partId, text: full } });
    }
  };
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.startsWith("data:")) handleData(line.slice(5).trim());
    }
  }
  if (buffer.trim().startsWith("data:")) handleData(buffer.trim().slice(5).trim());

  // SubQ closes a failed stream without an error event, so a reply that
  // never reached [DONE] is incomplete: fail it instead of saving a
  // truncated transcript as if the turn had succeeded.
  if (streamError) fail(sessionID, streamError);
  if (!sawDone) {
    fail(sessionID, "stream ended before the reply completed. Retry the turn.");
  }

  if (!full) {
    fail(sessionID, finishReason === "length"
      ? "response was truncated with no visible text; narrow the prompt and retry."
      : "model returned no visible text.");
  }

  messages.push({ role: "assistant", content: full });
  saveHistory(sessionID, messages);

  const tokens = {
    input: usage?.prompt_tokens ?? 0,
    output: usage?.completion_tokens ?? 0,
    reasoning: usage?.completion_tokens_details?.reasoning_tokens ?? 0,
    cache: { read: usage?.prompt_tokens_details?.cached_tokens ?? 0 },
  };
  emit({
    type: "step_finish",
    sessionID,
    part: { reason: finishReason === "length" ? "length" : "stop", tokens },
  });
  process.exit(0);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "--version" || command === "-v" || command === "version") {
  process.stdout.write(`${VERSION}\n`);
} else if (command === "models") {
  for (const model of MODELS) process.stdout.write(`${model.id} ${model.label}\n`);
} else if (command === "run") {
  run(rest).catch((error) => fail("", error.message || String(error)));
} else {
  process.stderr.write(`${VERSION}\nUsage: subq run --format json [--model <id>] [--session <id>] [--effort low|high|max]\n`);
  process.exit(command ? 2 : 0);
}
