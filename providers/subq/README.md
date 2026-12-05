# SubQ provider bridge

Velum Code talks to local CLI processes; SubQ (by Subquadratic) is an
API-only model service with no CLI. This bridge is that CLI: a small Node
script that speaks Velum's provider protocol on stdout and SubQ's
OpenAI-compatible Chat Completions API over HTTPS.

- API: `POST https://api.subq.ai/v1/chat/completions` (streaming, with
  `stream_options.include_usage` so the trailing chunk carries token usage),
  models `subq-savant-1.4` / `subq-savant-latest`, `reasoning_effort`
  low|high|max. Temperature is omitted (Savant only accepts `1`). Reasoning
  arrives in `delta.reasoning` and is not shown as the answer. A stream that
  ends before `data: [DONE]` is a failed turn, never a saved transcript.
- Events emitted (`step_start`, cumulative `text`, `step_finish` with token
  usage, `error`) match `opencode run --format json`, which Velum already
  folds into chat, usage and history.
- Sessions: `--session ses_…` resumes a local history file under
  `~/.local/share/subq-bridge/sessions/` (hashed names, last 40 messages).
  SubQ Chat Completions is stateless; the bridge owns the transcript.
- API key order: `$SUBQ_API_KEY`, then `$VELUM_SUBQ_KEY_FILE` (the
  `subq.json` Velum Settings writes — the key is passed only to this
  process), then `~/.subq/config.json` (`{"api_key": "…"}`).
- Scope: chat/reasoning only. The bridge does not run files or shell tools;
  for tool-using SubQ work, OpenCode's built-in SubQ connection remains an
  option under the OpenCode provider.

Install (Windows):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-subq.ps1
```

Then choose **SubQ** in Velum's provider picker and paste your key with the
**SubQ API key** button (get one at https://console.subq.ai/api-keys).
