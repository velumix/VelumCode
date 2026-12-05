# VelumCode2 — Architecture Inventory (card #2)

Status: P0 inventory for the Electron + napi-rs rewrite (DESIGN §3.1).
Base: `velumix/VelumCode` `velumcode2` branch @ `46badf2` (v0.7.38).

Every v1 Rust module, React surface, and smoke script, with a migration
verdict. **Keep** = ships unchanged as a napi addon. **Evolve** = same
logic, new shell binding. **Replace** = new implementation behind the same
contract.

## 1. Rust backend — `src-tauri/src/*.rs` (47 modules)

Crate `velum-code`, edition 2021. Converted to a napi workspace (`velum-core`
+ `velum-pty`); Tauri IPC bindings are deleted wholesale — the logic in each
module below stays.

### Core engine (Keep — no changes except `#[napi]` surface)

| Module | Purpose | Verdict |
| --- | --- | --- |
| `runner.rs` (124 KB) | One provider process per turn, bound to tab + workspace | Keep (biggest module) |
| `provider_events.rs` (63 KB) | Translate provider streams into desktop/phone event vocabulary | Keep |
| `events.rs` (35 KB) | Fold `muse exec --json` JSONL into UI `AgentEvent`s | Keep |
| `muse_msp.rs` / `muse_view.rs` | Muse MSP connection + view notifications | Keep |
| `claude_control.rs` / `codex_control.rs` | Claude SDK host protocol / Codex app-server v2 over child stdio | Keep |
| `provider_control.rs` | Thin shim over the three adapters | Keep |
| `child_process.rs` | Own CLI process tree, poll pipes without waiting for EOF | Keep |
| `provider_usage.rs` / `provider_models.rs` / `provider_progress.rs` | Counters / model capability reads / connection facts | Keep |
| `providers.rs` / `provider_auth.rs` | Fixed provider identities; cancellable CLI login | Keep |
| `interactions.rs` (38 KB) | Turn-owned approval state (replay never authorizes) | Keep |
| `message_queue.rs` | Pending messages shared by desktop + phone | Keep |
| `app_context.rs` | Local context checks (no prompts/credentials leave) | Keep |

### Terminals, tools, sandbox (Keep)

| Module | Purpose | Verdict |
| --- | --- | --- |
| `pty.rs` | `portable-pty` + ConPTY, multi-session | Keep (`velum-pty` addon) |
| `workspace_tools.rs` (42 KB) | Host tools confined to selected project; resumable search | Keep |
| `workspace_access.rs` (59 KB) | Per-workspace/provider/permission-revision evidence | Keep |
| `tool_bridge.rs` (55 KB) | Per-turn MCP caps; ephemeral stdio adapters | Keep |
| `tool_control.rs` | Isolated Chromium profile browser previews; native access | Keep (CDP tab joins this surface) |
| `tool-browser.cjs` / `tool-native.ps1` | Tool shims (browser/native) | Keep |

### App shell (Evolve — logic kept, Tauri glue replaced with Electron)

| Module | Purpose | Verdict |
| --- | --- | --- |
| `lib.rs` | Module graph + Tauri command registration | Replace (napi exports + `ipcMain` handlers) |
| `desktop.rs` | Tray lifetime, notification policy, single-instance | Evolve (Electron `Tray` / `requestSingleInstanceLock` / `Notification`) |
| `windows_notifications.rs` | Toasts + COM activator | Evolve (`Notification` + click-to-focus) |
| `history.rs` | Bounded snapshots, one background writer thread | Keep |
| `session_log.rs` | Backend replay buffers for phone reconnect | Keep |
| `storage.rs` / `preferences.rs` | Atomic JSON snapshots; device-local prefs | Keep |
| `updates.rs` | Signed GitHub releases, downloaded outside WebView | Evolve (`electron-updater`, same `latest.json` feed) |

### Product surfaces (Keep)

| Module | Purpose | Verdict |
| --- | --- | --- |
| `kanban.rs` | Atomic workspace boards (300 cards, prerequisites, Trash, revisions) | Keep |
| `memory.rs` / `memory_v2.rs` | Markdown vault / SQLite FTS5 store | Replace with one (DESIGN §5.5, card #16) |
| `bots.rs` / `bot_actions.rs` / `automation.rs` | Identities, vaults, action envelope, bounded scheduling | Keep |
| `plugins.rs` / `plugin_catalog.rs` / `plugin_github.rs` | Local plugins, metadata directory, pinned downloads | Keep (import paths only) |
| `skills.rs` / `skill_catalog.rs` / `skill_github.rs` | `SKILL.md` packs, catalog, downloads | Keep |
| `github.rs` | Live GitHub account/repo integration | Keep |
| `remote.rs` / `remote_auth.rs` / `tailscale.rs` / `usb.rs` | Loopback server, pairing, Tailscale `:8443`, USB ADB | Keep (transport-agnostic) |

## 2. React frontend — `src/` (unchanged shell)

~70 components in `src/components/` + `src/remote/`. Grouped by surface;
none need replacement — the renderer survives the shell swap. New work adds
`BrowserView.tsx` (CDP + `webContentsView` tab, card #5) and the cost
dashboard (card #17).

- **Chat/studio:** `ChatView`, `TabBar`, `TitleBar`, `AgentActivity`,
  `CommandPalette`, `ChoiceMenu`, `ProviderPicker`, `ModelControls`,
  `SwarmPicker`, `ToolPicker`, `SkillPicker`, `MessageQueue`, `SearchBar`,
  `TerminalView`, `SessionDashboard`, `UsageStrip`, `ProviderWait`.
- **Diffs/GitHub:** `diffViewer`, `GitPanel`, `GitHubHub`, `GitChip`.
- **Workspaces:** `KanbanPanel`, `MemoryPanel`, `ContextPanel`, `BotsPanel`
  (`BotAvatar`, `BotEnergyOrb`), `ScheduleFields`.
- **Plugins/skills:** `PluginPanel`, `PluginDirectory`, `SkillsPanel`,
  `ToolsSettings`.
- **Remote/settings:** `RemotePanel`, `SettingsPanel`, `AntigravityLogin`,
  `ClaudeLogin`, `RequestRecovery`, `CorrectionComposer`.
- **Services:** `github.ts`, `kanban.ts`, `bots.ts`, `memory.ts`,
  `providers.ts`, `skills.ts`, `plugins.ts`, `tokenOptimizer.ts`,
  `desktopHistory.ts`, `messageQueue.ts`, `startup*.ts`, `updates.ts`.
- **Mobile:** `src/remote/` (transcript rendering, reconnects).

## 3. Tests and smokes (the gate family — keep + extend)

`npm run check` (the P0 gate): `tsc` + `vite build` + Playwright (220+ UI +
WCAG 2.1 AA specs in `tests/ui/`) + `tests/*.test.mjs` (plugin-sdk,
gitstatus, token-optimizer) + `cargo test --lib` (300+ Rust tests) + fmt +
Clippy `-D warnings` (CI) + legal/doc link integrity.

| Script | Covers | Verdict |
| --- | --- | --- |
| `check:tools` / `:native` | MCP, provider fixtures, search/vault, browser timing, desktop input/capture | Keep |
| `check:bots` | Identity, private memory, handoffs, cancel, stale-board, restart | Keep |
| `check:remote` | Real Tailscale + phone browser (needs sign-in) | Keep |
| `check:extensions` | Plugins, Kanban, permissions, crash recovery | Keep |
| `check:native` | WebView2/IPC/ConPTY smoke → becomes Electron/Chromium smoke | Evolve |
| `check:provider-mcp` | CLI config + adapter discovery | Keep |
| `check:permissions` | Build + permissions smoke | Keep |
| `providers-live-smoke.mjs --live` | Signed-in Muse/Agy replies (opt-in; blocks reported as blocked) | Keep |

New for VelumCode2: napi addon build step in `check`, CDP/browser smoke,
and the updater re-proof smokes (card #20). Scripts dir (`scripts/`): 20
`.mjs`/`.ps1`/`.gradle` files (build, legal, smokes) — only `install.ps1`,
`make-assets.ps1`, `build-release.ps1`, and `build-android.ps1` change with
electron-builder; the rest is untouched.

## 4. Electron mapping summary

| Layer | v1 (Tauri) | VelumCode2 (Electron + napi) |
| --- | --- | --- |
| Shell | Tauri 2 `src-tauri/` | `electron/` (main + preload + renderer) |
| Native | Rust behind Tauri IPC | napi workspace (`velum-core`, `velum-pty`) |
| IPC | `@tauri-apps/api` | `ipcMain` + `contextBridge` (same method names) |
| Browser | WebView2 (rendering only) | Full Chromium: CDP + `webContentsView` (card #5) |
| Bundling | NSIS + minisign | electron-builder NSIS + `electron-updater` |
| UI/tests | React 19 + Playwright | Unchanged |

## 5. Checkout notes

Dirty at inventory time (pre-existing, untouched by this work):
`src/components/KanbanPanel.tsx` (+10 lines). Baseline `npm run check` runs
against the working tree as found.
