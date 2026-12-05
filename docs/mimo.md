# MiMo Code provider

MiMo Code is Xiaomi's agentic coding CLI (`mimo`), a fork of OpenCode. Velum
runs `mimo run --format json -m provider/model` headless with the prompt on
stdin; sessions resume with `mimo run --session ses_…`. The event stream is
OpenCode's, so the same parser folds text, tools, usage and errors.

## Install and sign in

The Windows installer puts `mimo.exe` in `~/.mimocode/bin` without adding it
to PATH; Velum probes that folder directly.

```bash
mimo --version             # e.g. 0.1.18
mimo providers login       # stores credentials in ~/.local/share/mimocode/auth.json
mimo models                # xiaomi/mimo-v2.6-flash — window 1.05M, …
```

`mimo models` lists models even when signed out, so Velum shows a notice in
the model picker until `auth.json` holds a credential. A turn without one fails
with `MiMo Code: Invalid API Key`.

## Models and permissions

- Models come from `mimo models` (`xiaomi/mimo-v2.6-flash`, `-pro`,
  `-pro-ultraspeed`). They expose no effort variants, so depth is chosen by
  model and the reasoning picker stays hidden.
- YOLO maps to `--dangerously-skip-permissions` (MiMo has no `--auto`).
- Velum's project tools reach MiMo per turn through `MIMOCODE_CONFIG_CONTENT`
  (an in-memory `mcp.velum_code` overlay); nothing is written to MiMo's config.
  MiMo also loads the MCP servers in `~/.claude.json` on its own.
- `/swarm` and `delegate_task` accept `mimo` (alias `mimo-code`) as a worker via
  Bonsai's `bonsai_swarm.py`: `mimo run --format json`, read-only workers use
  MiMo's `plan` agent.
