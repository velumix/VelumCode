// SubQ bridge contract tests: run the real bridge (providers/subq/subq.mjs)
// against a local mock of SubQ's Chat Completions SSE API. No network, no key.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const bridge = fileURLToPath(new URL("../providers/subq/subq.mjs", import.meta.url));

function sse(events) {
  return events.map((e) => `data: ${e === "[DONE]" ? "[DONE]" : JSON.stringify(e)}\n\n`).join("");
}

function startMock(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push(JSON.parse(body || "{}"));
      handler(requests.length, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, requests, port: server.address().port }),
    );
  });
}

function runBridge(port, home, prompt, session) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [bridge, "run", "--format", "json", "--model", "subq-savant-1.4", "--session", session, "--effort", "high"],
      {
        env: {
          ...process.env,
          SUBQ_API_KEY: "test-key-for-mock",
          SUBQ_BASE_URL: `http://127.0.0.1:${port}/v1`,
          SUBQ_BRIDGE_HOME: home,
        },
      },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("error", reject);
    child.on("close", () =>
      resolve(out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))),
    );
    child.stdin.end(prompt);
  });
}

test("bridge streams text, forwards usage, and resumes history", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "subq-bridge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { server, requests, port } = await startMock((_n, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      sse([
        { choices: [{ delta: { reasoning: "thinking" } }] },
        { choices: [{ delta: { content: "Hello" } }] },
        { choices: [{ delta: { content: " world" }, finish_reason: "stop" }] },
        {
          choices: [],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 9,
            prompt_tokens_details: { cached_tokens: 3 },
            completion_tokens_details: { reasoning_tokens: 5 },
          },
        },
        "[DONE]",
      ]),
    );
  });
  t.after(() => server.close());

  const first = await runBridge(port, home, "Say hello", "ses_unit");
  assert.equal(first[0].type, "step_start");
  assert.equal(first.at(-1).type, "step_finish");
  const text = first.filter((e) => e.type === "text").at(-1);
  assert.equal(text.part.text, "Hello world");
  assert.deepEqual(first.at(-1).part.tokens, {
    input: 12,
    output: 9,
    reasoning: 5,
    cache: { read: 3 },
  });
  // The request must ask SubQ for the trailing usage chunk.
  assert.deepEqual(requests[0].stream_options, { include_usage: true });
  assert.equal(requests[0].reasoning_effort, "high");

  const second = await runBridge(port, home, "Again", "ses_unit");
  assert.equal(second.at(-1).type, "step_finish");
  // History is resent each turn: user, assistant, user.
  assert.deepEqual(
    requests[1].messages.map((m) => m.role),
    ["user", "assistant", "user"],
  );
  assert.equal(requests[1].messages[1].content, "Hello world");
});

test("bridge fails a stream that ends before [DONE] instead of saving it", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "subq-bridge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { server, port } = await startMock((_n, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // Content, then the connection just ends: no finish, no [DONE].
    res.end(sse([{ choices: [{ delta: { content: "partial" } }] }]));
  });
  t.after(() => server.close());

  const events = await runBridge(port, home, "Say hello", "ses_cut");
  assert.equal(events.at(-1).type, "error");
  assert.match(events.at(-1).error.message, /before the reply completed/);
  assert.equal(events.some((e) => e.type === "step_finish"), false);
});
