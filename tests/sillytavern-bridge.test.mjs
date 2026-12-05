// SillyTavern bridge contract tests: run the real bridge
// (providers/sillytavern/sillytavern.mjs) against a local mock of a
// SillyTavern server (index cookie, /csrf-token, chat-completions generate).
// No network, no real ST install.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const bridge = fileURLToPath(new URL("../providers/sillytavern/sillytavern.mjs", import.meta.url));

function sse(events) {
  return events.map((e) => `data: ${e === "[DONE]" ? "[DONE]" : JSON.stringify(e)}\n\n`).join("");
}

function startMock(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : {} });
      handler(req.url, requests.length, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, requests, port: server.address().port }),
    );
  });
}

function runBridge(port, home, prompt, session, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [bridge, "run", "--format", "json", "--session", session],
      {
        env: {
          ...process.env,
          SILLYTAVERN_URL: `http://127.0.0.1:${port}`,
          SILLYTAVERN_SOURCE: "openai",
          SILLYTAVERN_MODEL: "mock-model-1",
          SILLYTAVERN_BRIDGE_HOME: home,
          ...extraEnv,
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

test("bridge handshakes CSRF, streams text, forwards usage, resumes history", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "st-bridge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { server, requests, port } = await startMock((url, _n, res) => {
    if (url === "/") {
      res.writeHead(200, { "Set-Cookie": "session=mock-cookie; Path=/", "Content-Type": "text/html" });
      res.end("<html>st</html>");
      return;
    }
    if (url === "/csrf-token") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: "mock-csrf" }));
      return;
    }
    if (url === "/api/backends/chat-completions/generate") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        sse([
          { choices: [{ delta: { content: "Hello" } }] },
          { choices: [{ delta: { content: " tavern" }, finish_reason: "stop" }] },
          { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } },
          "[DONE]",
        ]),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => server.close());

  const first = await runBridge(port, home, "Hi there", "ses_fixture1");
  assert.equal(first.at(-1).type, "step_finish");
  assert.equal(first.at(-1).part.tokens.input, 11);
  assert.equal(first.at(-1).part.tokens.output, 7);
  const text = first.filter((e) => e.type === "text").at(-1);
  assert.equal(text.part.text, "Hello tavern");

  const generate = requests.find((r) => r.url.includes("/generate"));
  assert.equal(generate.body.chat_completion_source, "openai");
  assert.equal(generate.body.model, "mock-model-1");
  assert.equal(generate.headers["x-csrf-token"], "mock-csrf");
  assert.match(generate.headers.cookie || "", /session=mock-cookie/);
  assert.deepEqual(generate.body.messages, [{ role: "user", content: "Hi there" }]);

  const second = await runBridge(port, home, "Again", "ses_fixture1");
  assert.equal(second.at(-1).type, "step_finish");
  const resumed = requests.filter((r) => r.url.includes("/generate")).at(-1);
  assert.equal(resumed.body.messages.length, 3);
  assert.equal(resumed.body.messages[1].content, "Hello tavern");
});

test("bridge fails clearly when SillyTavern is not running", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "st-bridge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const events = await runBridge(9, home, "Hi", "ses_fixture2");
  const error = events.find((e) => e.type === "error");
  assert.ok(error, "expected an error event");
  assert.match(error.error.message, /could not reach SillyTavern/);
});

test("bridge requires a configured source", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "st-bridge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const events = await runBridge(9, home, "Hi", "ses_fixture3", { SILLYTAVERN_SOURCE: "" });
  const error = events.find((e) => e.type === "error");
  assert.ok(error, "expected an error event");
  assert.match(error.error.message, /no chat-completion source/);
});
