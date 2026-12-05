# SillyTavern bridge

SillyTavern is a locally installed LLM *frontend* — it generates nothing
itself and publishes no external generation API. This bridge lets Velum Code
treat a running SillyTavern server as a chat provider anyway: it drives ST's
own internal chat-completions endpoint (`/api/backends/chat-completions/generate`)
with the connection ST is already configured to use, and translates the reply
into the OpenCode-shaped NDJSON event stream Velum's runner consumes.

Install with `scripts/install-sillytavern.ps1` (copies this folder to
`%USERPROFILE%\.local\bin`, which Velum probes for provider CLIs; needs
Node.js). Then start SillyTavern (default `http://127.0.0.1:8000`), connect a
Chat Completion API in ST, and choose **SillyTavern** in Velum.

Configuration (first hit wins per field): environment variables
(`SILLYTAVERN_URL`, `SILLYTAVERN_SOURCE`, `SILLYTAVERN_MODEL`,
`SILLYTAVERN_CUSTOM_URL`, `SILLYTAVERN_USER`, `SILLYTAVERN_PASSWORD`), then
`~/.sillytavern-bridge.json`, then ST's saved settings
(`data/default-user/settings.json` under `SILLYTAVERN_HOME` / `~/SillyTavern`).

Limits, honestly:

- **Chat only.** No file/shell/MCP tools of its own; YOLO has no effect.
  Characters, lorebooks, and ST prompt assembly are *not* applied — the
  bridge sends the Velum conversation as plain messages, so ST acts as a
  connection/model pipe, not as a character frontend.
- **Chat Completion connections only.** Text Completion connections in ST
  are not driven by this bridge.
- **Internal API.** The endpoint, session cookie, and CSRF handshake are
  ST's own web-UI surface and may change across ST releases. API keys never
  pass through Velum or this bridge; the ST server reads its own secrets.
- Sessions keep the last 40 messages locally under
  `~/.local/share/sillytavern-bridge/sessions/` (hashed file names).
