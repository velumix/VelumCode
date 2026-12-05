# SubQ provider

SubQ (by Subquadratic) is Velum's seventh native provider and the only
API-only one: there is no SubQ CLI, so Velum drives a small local bridge —
`subq run --format json` — that calls SubQ's OpenAI-compatible API and emits
the same event stream Velum already understands. Models are **SubQ Savant**
(`subq-savant-1.4`, or the moving `subq-savant-latest` alias): 4M-token
context, reasoning at **low / high / max** (Savant always reasons; `none` is
rejected by the API).

## Install

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-subq.ps1
```

This copies the bridge (`providers/subq/subq.ps1` + `subq.mjs`, needs
Node.js) into `%USERPROFILE%\.local\bin`, which Velum probes for provider
CLIs. Bridge source and design notes: [providers/subq/README.md](../providers/subq/README.md).

## API key

Get a key at [console.subq.ai/api-keys](https://console.subq.ai/api-keys),
then in Velum choose **SubQ** in the provider picker and click **Add SubQ
API key**. Velum verifies the key against `api.subq.ai` before saving it in
its app-config folder (`subq.json`): because SubQ's model list is public,
verification probes Chat Completions with a deliberately invalid
`temperature` — SubQ checks auth first and rejects the body before anything
is generated or billed, so a 400 means the key is live and a 401 means it is
not. The key is passed only to the bridge process and never enters the repo,
logs, or browser storage. A `SUBQ_API_KEY` environment variable, when set,
takes precedence. (SubQ Snap, the `subq-snap-1.3` decisions API, is a
separate typed-decision service and is not a chat model, so it is not part
of this provider.)

## Scope and limits

- **Chat/reasoning only.** The bridge has no file, shell, or MCP tools of
  its own (YOLO has no effect). SubQ bots keep their Velum identity, memory,
  Kanban and handoff flow, but cannot act on files. For tool-using SubQ
  work, OpenCode's built-in SubQ connection remains available under the
  OpenCode provider.
- **Pricing:** pay-as-you-go — $0.10 per 1M input tokens, $0.50 per 1M
  output (reasoning included), $0.01 cached input. No long-context
  surcharge. A low balance surfaces as an HTTP 402 turn error.
- **Sessions:** SubQ Chat Completions is stateless, so the bridge keeps the
  transcript locally per session (`~/.local/share/subq-bridge/sessions/`,
  hashed names, last 40 messages) and resends it each turn.
- **Data:** per SubQ's docs, Chat Completions inputs/outputs are deleted
  within 60 days unless your organization has zero data retention.
