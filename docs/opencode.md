# OpenCode provider

OpenCode is the open-source multi-model CLI (`opencode`) Velum drives as its
sixth native provider. Velum runs `opencode run --format json -m provider/model`
headless; sessions resume with `opencode run --session ses_…`.

## Install

Windows package managers are not supported. Download the standalone binary and
put `opencode.exe` on PATH (or in `~/.local/bin`, which Velum probes):

- [Windows x64](https://opencode.ai/update/api/latest/cli/opencode/opencode-windows-x64.zip)

```powershell
# or: curl -fsSL https://opencode.ai/v2/install | bash  (macOS/Linux)
opencode --version          # e.g. opencode v2.4.3
opencode models             # one provider/model id per line
```

## Models

`opencode models` lists every model across configured providers in
`provider/model` format (Velum's model catalog mirrors it). Connect providers
inside OpenCode with `/connect`, then `/models` to select. Depth is chosen by
model — OpenCode has no Velum reasoning-effort flag.

## Usage limits (tracked)

Limits change over time; this section records what was verified and where the
live source of truth lives. Checked December 1, 2026.

| Plan | Price | How it is limited |
| --- | --- | --- |
| Free models (`opencode/*-free`, promo models) | $0 | Limited-time promotional access with a rolling window. A live probe hit `provider.free-limit` (HTTP 429) with `retryAfterMs` ≈ 53 minutes. Third-party guides put the free allowance at ~200 requests/day; treat the 429 + retry hint as authoritative on your account. |
| OpenCode Go | $10/month | Each model has its own monthly dollar allowance at Go token prices, in $15 / $30 / $60 tiers (Go Plus: $60 / $120). Windows: 5-hour = 20% of the monthly allowance; weekly = 50%. Usage counts in dollars, not requests. |
| OpenCode Go Plus | $40/month | Same per-model dollar allowances scaled ×4 (5-hour 20%, weekly 50%). Built for larger projects. |

- Official Go plans and per-model table:
  [opencode.ai/console/go](https://opencode.ai/console/go) (model names in the
  table render as images; read the page itself for the current row).
- Official provider setup: [opencode.ai/docs/providers](https://opencode.ai/docs/providers/)
- ChatGPT sign-ins in OpenCode are capped by default below each model's real
  context window (GPT-6.1 Sol and newer: 500,000 input tokens; older: 272,000).

### What Velum does at the limit

A limit surfaces as an `error` record (`provider.free-limit`, HTTP 429) on the
OpenCode JSON stream. Velum folds it into a failed turn carrying the provider's
message — retry after the hinted wait, switch to another `opencode/*` model, or
connect a provider / subscribe to Go. Velum does not auto-retry or switch models.
