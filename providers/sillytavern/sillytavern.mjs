#!/usr/bin/env node
// Velum Code bridge for SillyTavern — a locally installed LLM frontend, spoken
// to as a local CLI. SillyTavern has no public generation API, so this bridge
// drives a running SillyTavern server (default http://127.0.0.1:8000) through
// the same internal chat-completions endpoint its own web UI uses, and emits
// the NDJSON event shapes Velum already understands (`opencode run --format
// json`), so the runner, usage accounting and history need no ST-specific code.
//
// Usage:
//   sillytavern --version
//   sillytavern models
//   sillytavern run --format json [--model <id>] [--session <ses_id>]
// The prompt arrives on stdin (Velum stages it as a file). Conversation
// history is kept locally per session id; SillyTavern connections are
// stateless from this bridge's point of view.
//
// Configuration (first hit wins per field): environment, then
// ~/.sillytavern-bridge.json {"url","source","model","custom_url","user","password"},
// then SillyTavern's own saved settings (data/default-user/settings.json under
// SILLYTAVERN_HOME / ~/SillyTavern) for source+model, then defaults
// (url http://127.0.0.1:8000). API keys never pass through this bridge: the ST
// server reads the secrets it already holds for the chosen source.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const VERSION = "sillytavern-bridge 1.0.0";
const MAX_HISTORY_MESSAGES = 40;
const MODEL_FIELDS = [
  "custom_model", "openai_model", "claude_model", "openrouter_model",
  "google_model", "deepseek_model", "groq_model", "mistralai_model",
  "cohere_model", "xai_model", "aimlapi_model", "moonshot_model",
];

function emit(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function fail(sessionID, message) {
  emit({ type: "error", sessionID, error: { message: `SillyTavern: ${message}` } });
  process.exit(0);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function bridgeConfig() {
  const file = process.env.SILLYTAVERN_CONFIG || join(homedir(), ".sillytavern-bridge.json");
  return readJson(file) || {};
}

/// Best-effort discovery of the connection SillyTavern itself is configured
/// to use, so the model picker and turns work without duplicating ST setup.
function stSettings() {
  const homes = [];
  if (process.env.SILLYTAVERN_HOME) homes.push(process.env.SILLYTAVERN_HOME);
  homes.push(join(homedir(), "SillyTavern"), join(homedir(), "sillytavern"));
  if (process.env.SILLYTAVERN_DATA) homes.unshift(process.env.SILLYTAVERN_DATA);
  for (const home of homes) {
    for (const candidate of [
      join(home, "data", "default-user", "settings.json"),
      join(home, "settings.json"),
      home.endsWith("settings.json") ? home : "",
    ]) {
      if (!candidate) continue;
      const parsed = readJson(candidate);
      const oai = parsed?.oai_settings;
      if (oai && typeof oai === "object") return oai;
    }
  }
  return {};
}

function config() {
  const saved = bridgeConfig();
  const st = stSettings();
  const pick = (env, savedValue, stValue, fallback = "") =>
    (process.env[env] && process.env[env].trim()) ||
    (typeof savedValue === "string" && savedValue) ||
    (typeof stValue === "string" && stValue) ||
    fallback;
  let model = pick("SILLYTAVERN_MODEL", saved.model, "");
  if (!model) {
    for (const field of MODEL_FIELDS) {
      if (typeof st[field] === "string" && st[field]) {
        model = st[field];
        break;
      }
    }
  }
  return {
    url: pick("SILLYTAVERN_URL", saved.url, "", "http://127.0.0.1:8000").replace(/\/$/, ""),
    source: pick("SILLYTAVERN_SOURCE", saved.source, st.chat_completion_source, ""),
    model,
    customUrl: pick("SILLYTAVERN_CUSTOM_URL", saved.custom_url, st.custom_url, ""),
    user: pick("SILLYTAVERN_USER", saved.user, "", ""),
    password: pick("SILLYTAVERN_PASSWORD", saved.password, "", ""),
  };
}

function sessionDir() {
  const dir = process.env.SILLYTAVERN_BRIDGE_HOME || join(homedir(), ".local", "share", "sillytavern-bridge", "sessions");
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
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ messages: messages.slice(-MAX_HISTORY_MESSAGES) }));
  renameSync(temp, file);
}

function parseArgs(argv) {
  const args = { model: "", session: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--model") args.model = argv[++i] || "";
    else if (arg === "--session") args.session = argv[++i] || "";
    // --format json, --effort, --auto and unknown flags are accepted for CLI parity.
  }
  return args;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/// Minimal cookie jar + CSRF handshake against the ST server. ST's web UI
/// fetches /csrf-token and sends it as X-CSRF-Token; its session rides a
/// cookie set by the index page. Basic-auth credentials, when configured,
/// are sent on every request.
async function stSession(cfg) {
  const jar = new Map();
  const absorb = (res) => {
    const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const cookie of cookies) {
      const pair = cookie.split(";")[0];
      const at = pair.indexOf("=");
      if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  };
  const headers = () => {
    const out = {};
    if (jar.size) out.Cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    if (cfg.user) out.Authorization = `Basic ${Buffer.from(`${cfg.user}:${cfg.password}`).toString("base64")}`;
    return out;
  };
  let home;
  try {
    home = await fetch(`${cfg.url}/`, { headers: headers(), signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new Error(`could not reach SillyTavern at ${cfg.url} (${error.message}). Start SillyTavern, or set SILLYTAVERN_URL.`);
  }
  absorb(home);
  if (home.status === 401) {
    throw new Error("SillyTavern rejected the login (401). Set SILLYTAVERN_USER / SILLYTAVERN_PASSWORD if basic auth is on.");
  }
  let csrf = "";
  try {
    const res = await fetch(`${cfg.url}/csrf-token`, { headers: headers(), signal: AbortSignal.timeout(15_000) });
    absorb(res);
    if (res.ok) {
      const body = await res.json().catch(() => null);
      if (body && typeof body.token === "string") csrf = body.token;
    }
  } catch {
    // CSRF may be disabled server-side; generation will tell us if not.
  }
  return { headers, csrf };
}

async function run(argv) {
  const args = parseArgs(argv);
  const sessionID = args.session || `ses_st${Date.now().toString(36)}`;
  const cfg = config();
  const model = !args.model || args.model === "current" ? cfg.model : args.model;
  if (!cfg.source) {
    fail(sessionID, "no chat-completion source is configured. Open SillyTavern, connect an API on its API Connections page, or set SILLYTAVERN_SOURCE (e.g. openai, custom, claude).");
  }
  if (!model) {
    fail(sessionID, "no model is configured. Pick a model in SillyTavern, or set SILLYTAVERN_MODEL.");
  }
  const prompt = (await readStdin()).trim();
  if (!prompt) fail(sessionID, "empty prompt.");

  const messages = loadHistory(sessionID);
  messages.push({ role: "user", content: prompt });
  emit({ type: "step_start", sessionID, part: { id: "step-1" } });

  let session;
  try {
    session = await stSession(cfg);
  } catch (error) {
    fail(sessionID, error.message);
  }

  const body = {
    chat_completion_source: cfg.source,
    model,
    messages,
    stream: true,
    max_tokens: 4096,
  };
  if (cfg.source === "custom" && cfg.customUrl) body.custom_url = cfg.customUrl;

  let response;
  try {
    response = await fetch(`${cfg.url}/api/backends/chat-completions/generate`, {
      method: "POST",
      headers: {
        ...session.headers(),
        "Content-Type": "application/json",
        ...(session.csrf ? { "X-CSRF-Token": session.csrf } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(900_000),
    });
  } catch (error) {
    fail(sessionID, `request failed: ${error.message}`);
  }
  if (!response.ok || !response.body) {
    let detail = `HTTP ${response.status} from SillyTavern`;
    try {
      const parsed = await response.json();
      detail = parsed?.error?.message || parsed?.message || detail;
    } catch {
      // Keep the status-only detail.
    }
    if (response.status === 401 || response.status === 403) {
      detail += ". Check SillyTavern login/CSRF: open ST in a browser once, or set SILLYTAVERN_USER / SILLYTAVERN_PASSWORD.";
    }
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
    // ST passes backend chat chunks through; text-completion style chunks
    // carry `text` instead of a delta, so accept both.
    const delta = choice.delta?.content ?? choice.text;
    if (typeof delta === "string" && delta) {
      full += delta;
      emit({ type: "text", sessionID, part: { id: partId, text: full } });
    }
  };
  const handleLine = (line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("data:")) handleData(trimmed.slice(5).trim());
  };
  // ST may answer a non-streaming backend with one JSON body instead of SSE.
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const parsed = await response.json().catch(() => null);
    const text = parsed?.choices?.[0]?.message?.content ?? parsed?.choices?.[0]?.text ?? "";
    if (typeof text === "string" && text) {
      full = text;
      usage = parsed?.usage || null;
      sawDone = true;
      emit({ type: "text", sessionID, part: { id: partId, text: full } });
    } else if (parsed?.error) {
      fail(sessionID, parsed.error.message || "SillyTavern returned an error.");
    }
  } else {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        handleLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    if (buffer.trim()) handleLine(buffer);
  }

  if (streamError) fail(sessionID, streamError);
  if (!sawDone && !full) {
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
  const cfg = config();
  if (cfg.model) {
    process.stdout.write(`${cfg.model} SillyTavern connection (${cfg.source || "unconfigured"})\n`);
  }
  process.stdout.write("current SillyTavern current connection\n");
} else if (command === "run") {
  run(rest).catch((error) => fail("", error.message || String(error)));
} else {
  process.stderr.write(`${VERSION}\nUsage: sillytavern run --format json [--model <id>] [--session <id>]\n`);
  process.exit(command ? 2 : 0);
}
