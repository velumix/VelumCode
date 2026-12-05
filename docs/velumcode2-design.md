# VelumCode2 — Design Document

| Field | Value |
| --- | --- |
| Status | Draft for owner review (design only, no code yet) |
| Base | `velumix/VelumCode` `main` @ `46badf2` (v0.7.38) |
| Branch | `velumcode2` (long-lived; `main` kept shippable during migration) |
| Stack | **Electron (full Chromium)** shell + **Rust core via napi-rs**, **React 19 + TypeScript + Vite** UI |
| Board | Firebase workspace `velumcode2`, Pages board `velumix.github.io/velumcode2-kanban/` |
| Companion | This scaffold: `velumcode2/` at workspace root (design + Kanban, no source copy) |

## 1. Vision

Velum Code proved the thesis: one native Windows studio can host five coding
providers (Claude Code, Bonsai 2 Local GPU, OpenAI Codex, Google Antigravity,
Muse) with interactive terminals, swarm delegation, bot teams, a Markdown
memory vault, and phone remote control. **VelumCode2 keeps that stack and
shrinks every hard-won lesson into documented, tested contracts** — so a new
provider, a new bot, or a new plugin never again requires rediscovering how
the studio works. Success looks like: adding a provider becomes a checklist,
adding a bot becomes a template, and every paragraph in this document is
traceable to either a v1 module or a named change.

### Principles

- **Branch, not fork.** History, CI, and the updater feed stay shared; v1
  remains installable until 1.0.0 is declared.
- **Keep the proven core.** ConPTY lifecycle, headless-agent protocol, atomic
  board writes, crash recovery, and the smoke-test family are starting points,
  not re-litigations. The shell changes (Tauri → Electron, §3.1); the Rust
  logic underneath does not.
- **Two boards, two jobs.** The in-app Kanban runs workspace tasks with bots;
  the Firebase board runs the cross-repo program. Bridge explicitly, sync
  never silently.
- **Leak-free boundaries.** Prompts, answers, and workspace paths never cross
  provider, phone, or notification boundaries except through the one chosen
  channel the user enabled.
- **Tests are the contract.** Every checklist in §5–§6 names its smoke or
  suite; `npm run check` green is the gate for closing a phase.

## 2. Goals, non-goals, success criteria

**Goals:** (a) provider onboarding as a documented template; (b) one canonical
memory implementation (merge `memory.rs` + `memory_v2.rs`); (c) formal
Swarm/Bot contracts with budgets and handoff caps; (d) phone parity for
boards/bots/queues; (e) signed 1.0.0 with updater + legal pack.

**Non-goals:** macOS/Linux builds; rewriting the Rust core; cloud sync of transcripts;
a second Firebase project; silent auto-migration of user data.

**Success criteria:** `npm run check` + all `check:*` smokes green on the
`velumcode2` branch; a new-provider PR following §5.1 needs no architecture
discussion; `whoami`/`list-members`/`status` via the VelumCode2 CLI work
end-to-end; document §11 decisions recorded before P1 starts.

## 3. What carries over from v1 (techniques inventory)

Verdicts: **Keep** (unchanged), **Evolve** (same shape, hardened), **Replace**
(new design in §5).

| v1 technique (where) | Verdict | Note |
| --- | --- | --- |
| Rust backend, `src-tauri/src/*.rs` (45+ modules, mostly Tauri glue) | Evolve | Becomes napi-rs addons; shell moves to Electron (§3.1) |
| React 19 + TS + Vite, `src/` components + `src/remote/` | Keep | Design evolution, not rewrite |
| Headless sessions: `runner.rs` one `muse exec --json` child/turn | Keep | Basis for all providers |
| Tolerant stream folding: `events.rs`, `provider_events.rs` | Evolve | Fuzz against provider drift (§5.1) |
| PTY: `pty.rs` + xterm.js ConPTY, multi-session | Keep | Agent/Terminal separate conversations |
| Workspace access probes + scoped tools: `workspace_access.rs`, `workspace_tools.rs`, `tool_bridge.rs` | Keep | Unchanged security boundary |
| In-app Kanban: `kanban.rs` atomic boards, 300-card cap, prerequisites, Trash (50/30d), revision guard | Keep + bridge | Firebase bridge decision in §5.4 |
| Memory vault: `memory.rs` + `memory_v2.rs`, Obsidian Markdown, 1/3/8 KB budgets, review queue | Replace with one | Merge decision §5.5 |
| Bots: `bots.rs`, `bot_actions.rs`, cron handoffs, pause/stop | Evolve | Budget caps formalised §5.3 |
| Swarm: composer picker, `delegate_task`/`run_swarm`, Council Compare | Evolve | Roster contract §5.2 |
| Bonsai 2 dual GPU: `:8080` 27B + `:8090` 4B + `:8081` MCP, `<8GB` profile | Keep | Untouched unless provider template says otherwise |
| Token optimizer: `src/tokenOptimizer.ts` deterministic prefix, Bonsai pre-compression, trimmer | Keep | Preserves KV-cache hits |
| Remote: `remote.rs` loopback axum, cookies, live events; Tailscale `:8443`, USB ADB | Keep | Parity gaps bounded §5.6 |
| Tray + single-instance + notifications: `desktop.rs`, `windows_notifications.rs` | Keep | Leak-free notification text rule stays |
| Recovery: `history.rs` 1s checkpoints, atomic replace, bounded transcripts | Keep | Crash/lost-draft UX unchanged |
| SQLite automation storage: `rusqlite`, `automation.rs` | Keep | Bot/schedule persistence |
| Plugin sandbox: `packages/plugin-sdk`, `pluginRuntime.ts`, isolated worker | Keep | Same review/install/permission flow |
| Skills: `SKILL.md` packs, GitHub catalog, per-chat picker (≤8/turn) | Keep | Same picker contract |
| GitHub Hub: unified + side-by-side diffs, `github.rs` | Keep | Same split-studio surfaces |
| Updater: GitHub Releases + `latest.json`, minisign, NSIS installer | Evolve | electron-builder/electron-updater (NSIS) replaces minisign; 1.0.0 needs legal release gate |
| Test family: `npm run check` (build + Playwright 220+ + Rust 300+ + fmt/clippy + SDK/git/token tests) | Keep | Plus `check:tools*`, `check:bots`, `check:remote`, `check:native`, `check:extensions`, `check:provider-mcp` |
| Legal pack: `legal/notices`, `legal-check`, covered-source archives | Keep | `npm run legal:release` gates 1.0.0 |

### 3.1 Stack decision (decided 2026-11-29): Electron shell + Rust core, full Chromium

**Decision:** VelumCode2 uses **Electron with full Chromium** as the shell and
keeps the Rust core as **napi-rs native addons**. The browser serves both
jobs the move exists for — **agent-controlled browsing via CDP** and a
**user-visible browser tab** (`webContentsView`). Tauri does not reach this:
WebView2 renders Chromium but is not a controllable browser (no CDP session,
no extension host, no `webContents` navigation).

**What keeps:** all proven Rust logic (`runner`, `pty`, `workspace_access`,
`provider_*`, `remote`, `kanban`, `bots`, `automation`, `memory`) ships
unchanged as napi modules; React 19 + TS UI unchanged; Markdown vault,
skills, and plugin SDK unchanged.

**What gets replaced and how:** `src-tauri/` stops being a Tauri app and
becomes a napi-rs workspace (`velum-core`, `velum-pty`); Tauri IPC becomes
`ipcMain` + preload `contextBridge`; NSIS/minisign updater becomes
`electron-builder` + `electron-updater` (feed stays GitHub `latest.json`;
re-prove silent install + tab/draft preservation); tray / single-instance /
notifications are re-proved via Electron `Tray`,
`app.requestSingleInstanceLock`, and `Notification`; ConPTY stays in Rust
(`portable-pty`) inside the addon; the Bonsai servers are unchanged
(separate processes).

**Accepted costs:** ~150 MB installed size, a napi build toolchain in CI
(Rust + Node 24 pinned — `npm run check` gains a native-addon build step),
and a one-time shell migration (P0/P1 scope) before new-feature work.

## 4. Target architecture

```
User ──► React 19 UI (src/) ──► Electron preload bridge ──► Rust core (napi-rs)
           │                        │                 ├─ provider_*  (CLIs, auth, models, usage)
           │                        │                 ├─ runner/events (headless sessions, stream folding)
           │                        │                 ├─ pty (ConPTY terminals)
           │                        │                 ├─ workspace_access/tools (scoped file/git/vault/browser)
           │                        │                 ├─ kanban/memory (atomic boards, vault v2)
           │                        │                 ├─ bots/automation (cron, handoffs, SQLite)
           │                        │                 ├─ remote/tailscale/usb (phone companion)
           │                        │                 └─ plugins/skills/github/updates/legal
           └──► Remote web (src/remote/, :8443 or USB loopback, paired cookies)
```

Turn lifecycle (same shape, new Electron bridge): composer → `agent_new/send` →
`runner` spawns the provider CLI → `--json` stream folded by
`events`/`provider_events` into UI events → tool bridge executes scoped tools
→ results stream back → history checkpointed within 1s (atomic replace) →
notification on background finish (no prompt/answer text inside).

Branch discipline: `velumcode2` branches at 0.7.38; `main` continues if hot
fixes are needed (cherry-pick both ways). Version bumps to `1.0.0` only at
the P5 exit gate. v1 data dirs (`%APPDATA%/Velum Code`,
`Documents/Velum Code/Memory`) keep working under v1 until migration (card #12).

## 5. Subsystem designs

### 5.1 Providers & auth (`providers.rs`, `provider_auth.rs`, `provider_models.rs`, `claude_control.rs`, `codex_control.rs`, `muse_msp.rs`, `muse_view.rs`)

Adding a provider is five steps, in order: (1) **Probe** the CLI (`--version`,
config discovery — cf. `check:provider-mcp`); (2) **Auth** headless/browser
login + permission-session reset semantics (Claude/Agy validation report is
the template); (3) **Catalog** models + reasoning levels per provider,
remembered per provider; (4) **Protocol** — headless `--json` child per turn
via `runner`, folded by `events`/`provider_events`, with a recorded-stream
regression fixture; (5) **Usage** — per-turn counters (incl. resumed-thread
totals for Codex-style CLIs), tok/s, plan windows. YOLO toggles sandbox/
approval per tab; transports that cannot do interactive approval stay headed
in Terminal (documented, never faked). Bonsai 2 keeps its dual-server
`:8080`/`:8090` + `:8081` MCP bridge and `<8GB` KV profile; the token
optimizer's deterministic prefix + Bonsai pre-compression + trimmer
(`src/tokenOptimizer.ts`) is what keeps its context cheap.

### 5.2 Swarm (`SwarmPicker`, `/swarm`, `/delegate`)

The composer Swarm picker roster is the single source of truth: enabled
providers (`bonsai-fast`, `bonsai`, `claude`, `codex`, `antigravity`, `muse`,
OpenCode when added) plus eligible Velum Bots, 2–6 concurrent workers. Two
modes stay distinct — `delegate_task` (one focused slice) vs `run_swarm`
(parallel fan-out, Council Compare for review). Budgets per worker (turns,
tokens, wall-time) are enforced by the scheduler, surfaced on Swarm Worker
Cards and the shared swarm board, and mirrored on the phone. Council reviews
never auto-merge; a human (or the coordinator with an explicit instruction)
applies the winner.

### 5.3 Bots & cron (`bots.rs`, `bot_actions.rs`, `automation.rs`)

A bot is: avatar + role + preferred provider/model + `soul.md` + `agent.md`
+ default skills + a **private** Markdown vault
(`Documents/Velum Code/Memory/bots/<bot-id>/`). Assigning a bot to a Kanban
card creates a cron schedule with automatic teammate handoffs and per-run
caps; pause/stop guardrails are operator-visible. Identity + private recall
must validate across at least two providers (`check:bots` covers
Muse→Codex→Antigravity handoff, stale-board rejection, cancellation,
non-overlap, bounded history, restart). Handoff excerpts exclude unsent
messages and are byte-bounded.

### 5.4 Workspace boards — two surfaces, stated bridge

- **In-app Kanban** (`kanban.rs` + `KanbanPanel.tsx`): per-workspace, 4
  columns (Backlog / In progress / Review / Done), ≤300 cards, titles ≤160
  chars, details ≤8,000, storage ≤4 MB, prerequisites ≤20 with cycle/self
  rejection, Trash (50 cards / 30 days, restore keeps status/owner/due/
  prerequisites but clears auto-work). Writes carry a revision; stale writes
  are rejected and the editor is retained. Scheduler reconciles on startup;
  blocked work waits for every prerequisite in Done. Phone shares the board
  through the paired desktop; view-only cannot mutate.
- **Firebase program board** (this scaffold): cross-repo program tracking with
  RBAC (owner/editor/viewer), invite tokens, lean-field CLI writes, and the
  3-stage lifecycle. It is the only board agents edit from outside the app.

Bridge options (decision required §11): **(a)** none — separate by design;
**(b)** GitHub issue bridge (v1 already ships primitives); **(c)** manual
export/import JSON. Recommendation: (a) + (b) later; never silent sync.

### 5.5 Memory vault v2 (replace, §3)

Pick ONE implementation. Recommendation: promote `memory_v2.rs` semantics
(scoped retrieval, bounded context, suggestion capture) onto the
`memory.rs` surface (shared/project notes, review queue, pinning, correction
lessons), keep Obsidian-compatible YAML+Markdown on disk, keep the 1/3/8 KB
context budgets, and re-run the memory smoke before any provider template
work. Bot-private vaults (§5.3) are a separate namespace with the same rules.

### 5.6 Remote & Android (`remote.rs`, `remote_auth.rs`, `tailscale.rs`, `usb.rs`)

Loopback axum server + paired-cookie sessions; Tailscale Serve HTTPS `:8443`
or USB ADB loopback; one-use pairing, revocation, control vs view-only.
View-only cannot mutate boards/bots/queues or install plugins/skills — desktop
hosts plugin/skill install and Bonsai runtime management (documented gap,
not a silent omission). Background completions notify without prompt/answer
content. `check:remote` (real tailnet) and the USB fixture are both required
for P4 exit. Android APK stays a native companion with QR pairing.

### 5.7 Plugins, skills, GitHub, updates, legal

- **Plugins:** TypeScript SDK (`packages/plugin-sdk`), isolated worker
  runtime, package review + GitHub download pinned to a commit (no clone/build),
  cached community directory, per-tool permissions.
- **Skills:** `SKILL.md` packs, GitHub catalog search, ≤8 per turn, per-chat
  and per-bot picking.
- **GitHub Hub / Split Studio:** unified + side-by-side intra-line diffs,
  clickable file chips, token telemetry — no leaving the turn.
- **Updates:** signed GitHub releases + `latest.json` minisign feed, NSIS
  installer with branded pages + notification registration. Preview builds
  VelumCode2 builds with `electron-builder` (NSIS, same signed-feed target);
  never raw `cargo build --release` for shippable exes.
- **Legal:** drafts until `npm run legal:release` passes; dependency changes
  require notices/source review; bundles carry covered-source archives.

### 5.8 Control plane — the holes (cards #8, #11–#14, #17)

V1 is strong on execution but thin on the control plane around agents. Six
gaps, one card each, ordered by leverage:

- **Budgets & caps (#8, P1)** — per-turn/session token + wall-time caps,
  rate-limit backoff. The cheapest safety win; nothing else matters if a
  loop runs away.
- **Session archive + fork (#11, P2)** — searchable closed-tab history,
  branch-from-turn, JSON/Markdown export. Closes v1's named gap.
- **Hooks engine (#12, P2)** — pre/post-tool callbacks + workspace
  instructions. What makes bots feel custom instead of scripted.
- **MCP server lifecycle (#13, P2)** — install/enable provider MCP servers
  from the studio. The missing half of the plugin story.
- **Permission memory (#14, P2)** — per-tool allowlists, don't-ask-again,
  exportable team policy. YOLO stays per-tab; allowlists never widen
  sandbox silently.
- **Cost dashboard (#17, P3)** — per-provider spend/tok/s/failure in one
  view, incl. resumed-thread totals. Sells the multi-provider pitch.

## 6. Data, budgets & migration

| Store | Location | Key rules |
| --- | --- | --- |
| App state / boards | `%APPDATA%/Velum Code` (`boards/`, keyed by canonical workspace path) | Atomic replace, revision guard, 4 MB encoded cap |
| Memory vault | `Documents/Velum Code/Memory` (+ `bots/<id>/`) | YAML+Markdown, 1/3/8 KB retrieval budgets |
| SQLite automation | app config dir (`rusqlite`) | Bot/schedule persistence, single-writer |
| Transcripts / drafts | desktop checkpoints (1s) + browser fast-read | Bounded transcripts, cancelled ≠ replayed, missing resume IDs disclosed |
| Firebase board | `workspaces/velumcode2/{members,invites,meta,items,assets}` | Lean ≤15-key budget (CLI prunes), FS rules RBAC |

Migration (card #12, decision §11): inventory `%APPDATA%/Velum Code`,
`Documents/Velum Code/Memory`, boards keyed by workspace path, preferences.
Default: **auto-migrate with a first-run banner** describing what moved and a
one-click reset; never silently wipe. Uninstall must offer explicit data
choices. Provider auths are re-probed, never copied.

## 7. Security & privacy

- Provider boundary: prompts/context/files go only to the chosen provider (or
  100% local GPU for Bonsai). Sandboxed tools run at workspace scope;
  `workspace_access.rs` probes prove access (see `Project Context` →
  Test agent access after any provider/permission change).
- Phone boundary: paired cookies, one-use pairing, revocable devices,
  view-only read-only, session-derived workspace (phone cannot supply paths).
- Notification boundary: toasts carry no prompt/answer/workspace text.
- Credential boundary: `.kanban-ai.json` (Firebase refresh token) is
  gitignored, never echoed, never pasted into cards/PRs. Bootstrap owner is
  `c0deconnoiseur@gmail.com` in rules; VelumCode2 uses the same identity.
- Rule budget: editors stay under Firestore's 1,000-expression cap via the
  CLI's lean writes (≤14 keys on create, bloat pruned on patch). Raw REST
  writes are forbidden for agents.

## 8. Testing & QA gates

```powershell
npm run check               # TS + Vite build + Playwright + SDK/git/token + Rust
npm run check:tools         # MCP/provider fixtures/search/vault/browser timing (no model calls)
npm run check:bots          # bot identity, private memory, handoffs, cancel (no model calls)
npm run check:remote        # real Tailscale + phone browser (needs sign-in)
npm run check:extensions    # plugins, Kanban, permissions, crash recovery (internet)
npm run check:native        # WebView2/IPC/ConPTY smoke (interactive desktop)
npm run check:provider-mcp  # CLI config + adapter discovery (no model calls)
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings  # napi workspace in v2
```

Phase exits: P0 = `check` green on branch; P1 = providers-live smoke with
opt-in (`--live --installed`, report service blocks as blocked, never passed);
P2 = `check:bots` green; P4 = `check:remote` + USB fixture green; P5 =
release gate (`legal:release`, signed installer, Android CI) green.

## 9. Phased roadmap (maps 1:1 to the 21 seed cards: #1–#21)

| Phase | Theme | Exit gate |
| --- | --- | --- |
| **P0 Foundation** | Branch + DESIGN.md, architecture inventory, Firebase board live, migration note | `npm run check` green; `whoami` works |
| **P1 Providers** | Onboarding template, event-folding fuzz, usage/counters | Provider smoke + recorded-stream tests |
| **P2 Swarm & Bots** | Roster contract, Council reviews, bot vault/cron caps | `check:bots` green |
| **P3 Workspace** | In-app Kanban bridge, memory v2 merge | Board + vault smokes green |
| **P4 Remote** | Tailscale/USB parity, notifications leak-free | `check:remote` + USB fixture green |
| **P5 Release** | Signed NSIS, updater feed, APK, legal pack | `legal:release` + 1.0.0 candidate install |

## 10. Program Kanban (Firebase, workspace `velumcode2`)

**Boards are project-scoped — always.** Each project owns exactly one board:
a new project creates a new Firestore workspace and a new Pages board, never
a shared board. (Sun City RP = workspace `velumix` + `suncity-kanban` Pages;
VelumCode2 = workspace `velumcode2` + `velumcode2-kanban` Pages.) The in-app
Kanban follows the same rule automatically: one board per workspace folder.

- **Board:** `https://velumix.github.io/velumcode2-kanban/` (after deploy;
  scaffold in `velumcode2/kanban/`). **CLI:** `kanban-ai.mjs` v2.2 via the
  `velum-code2-kanban` skill. **Config:** `.kanban-ai.json` with
  `workspaceId: velumcode2` (gitignored).
- **Taxonomy:** statuses `Backlog | Ready | In Progress | In Review / QA | Done`;
  priorities `P0 Critical | P1 High | P2 Medium | P3 Low`; areas
  `Providers & Auth | Studio UI | Swarm & Bots | Workspace & Memory |
  Remote & Mobile | Release & QA`; phases `P0 Foundation | P1 Providers |
  P2 Swarm & Bots | P3 Workspace | P4 Remote | P5 Release`; `game`:
  `VelumCode2 | Migration`; repo always `velumix/VelumCode`,
  doc IDs `velumix__VelumCode#<number>`.
- **Lifecycle:** In Progress (claimed + checklist) → In Review / QA (on PR
  open) → Done (only after CI green + merge, N/N checked, read-back proof).
  `--body-file` for all multi-line bodies; two-step deletes; never steal a
  teammate's card; never commit the token. Full rules:
  `.agents/skills/velum-code2-kanban/SKILL.md` +
  `references/schema-and-guardrails.md`.
- **Deploy order:** rules → workspace root + `meta/board` seed (owner) →
  Pages publish → Editor invite → `whoami`. Until then, `data.json` is the
  local preview seed only (editing it does not touch Firestore).

## 11. Risks & open decisions (owner calls)

| # | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| D1 | Migration behavior | Auto-migrate + banner / fresh-start banner / manual | Auto-migrate + banner |
| D2 | In-app ↔ Firebase bridge | (a) none (b) GitHub issues (c) JSON export/import | (a) now, (b) later |
| D3 | Memory v2 winner | `memory.rs` / `memory_v2.rs` / merge | Merge onto v2 semantics §5.5 |
| D4 | First P1 provider task | Harden existing / add OpenCode caller | Harden existing first |
| D5 | 1.0.0 version bump timing | At P5 exit / earlier on branch | At P5 exit gate |
| D6 | Phone-parity scope | Boards+bots+queues (now) / plugins+skills later | Boards+bots+queues now |
| D7 | Shell + browser | **Decided:** Electron + napi-rs, full Chromium (CDP + user tab) | §3.1 |
| D8 | Board ownership | **Decided:** project-scoped; new project → new workspace + new Pages board | §10 |

**Risks:** provider CLI drift (mitigate: recorded-stream fixtures, §8);
Firebase rule budget (mitigate: CLI lean writes, never raw REST);
two-board confusion (mitigate: bridge decision D2 recorded + SKILL Rule 1);
data-loss on migration (mitigate: inventory-first card #12, explicit reset);
scope creep into a rewrite (mitigate: §2 non-goals + branch-only discipline).

**Electron risks:** napi build-chain breakage (mitigate: pinned Rust + Node 24,
addon build as a `check` gate); ~150 MB installed size (accepted, §3.1);
updater re-proving (mitigate: silent-install + tab/draft-preservation smokes
before P5).

## Appendix

- **Repo map (v1):** `src/` React UI · `src-tauri/src/*.rs` backend ·
  `src-tauri/nsis/` installer · `src/remote/` phone web app ·
  `packages/plugin-sdk/` + `examples/project-tools/` · `scripts/` build/smoke ·
  `docs/` user + dev guides · `tests/` Playwright + Node suites.
- **Board map (this scaffold):** `DESIGN.md` (this file) · `kanban/` (board +
  Firebase config + seed) · `.agents/skills/velum-code2-kanban/` (skill +
  CLI + schema ref) · `scripts/kanban-server.mjs` (local preview) ·
  `.kanban-ai.example.json` (token template) · `.gitignore` (secrets).
- **Technique provenance:** Sun City RP `CLAUDE.md` + `kanban/README.md` +
  `velumix-kanban/SKILL.md` (Firebase/RBAC/lean-budget lifecycle);
  VelumCode `README.md` + `docs/development.md` + `docs/kanban.md` (v1 stack,
  gates, in-app board semantics).

