# SillyTavern provider

[SillyTavern](https://docs.sillytavern.app/) is a locally installed LLM
frontend — it generates nothing itself and publishes no external generation
API. Velum's SillyTavern provider is a small local bridge
(`sillytavern run --format json`) that drives a **running** SillyTavern
server through the same internal chat-completions endpoint its own web UI
uses, and emits the event stream Velum already understands. Whatever Chat
Completion backend you connected in SillyTavern (OpenAI, Claude, a custom
OpenAI-compatible endpoint, …) is what answers; its API keys stay inside
SillyTavern and never pass through Velum.

## Install

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-sillytavern.ps1
```

This copies the bridge (`providers/sillytavern/sillytavern.ps1` + `.mjs`,
needs Node.js) into `%USERPROFILE%\.local\bin`, which Velum probes for
provider CLIs. Bridge source and design notes:
[providers/sillytavern/README.md](../providers/sillytavern/README.md).

Then:

1. Start SillyTavern (default `http://127.0.0.1:8000`).
2. In SillyTavern, open **API Connections** and connect a **Chat Completion**
   API; pick its model.
3. In Velum, choose **SillyTavern** in the provider picker. The model list
   shows the model SillyTavern is configured to use, plus a `current` alias.

## Configuration

First hit wins per field: environment variables, then
`~/.sillytavern-bridge.json`, then SillyTavern's own saved settings
(`data/default-user/settings.json` under `SILLYTAVERN_HOME` / `~/SillyTavern`).

| Setting | Env | Notes |
| --- | --- | --- |
| Server URL | `SILLYTAVERN_URL` | Default `http://127.0.0.1:8000` |
| Source | `SILLYTAVERN_SOURCE` | e.g. `openai`, `custom`, `claude`, `openrouter` |
| Model | `SILLYTAVERN_MODEL` | Overrides ST's configured model |
| Custom endpoint | `SILLYTAVERN_CUSTOM_URL` | For the `custom` source |
| Basic auth | `SILLYTAVERN_USER` / `SILLYTAVERN_PASSWORD` | When ST basic auth is on |

## Scope and limits

- **Chat/reasoning only.** The bridge has no file, shell, or MCP tools of
  its own (YOLO has no effect). Character cards, lorebooks, and ST's prompt
  assembly are not applied — Velum sends its conversation as plain messages,
  so SillyTavern acts as a connection/model pipe, not a character frontend.
- **Chat Completion connections only.** Text Completion connections in ST
  are not driven by this bridge.
- **Internal API.** The generate endpoint, session cookie, and CSRF
  handshake are SillyTavern's own web-UI surface and may change across ST
  releases; a handshake failure surfaces as a clear turn error.
- **Sessions:** the bridge keeps the transcript locally per session
  (`~/.local/share/sillytavern-bridge/sessions/`, hashed names, last 40
  messages) and resends it each turn.
