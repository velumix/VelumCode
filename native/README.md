# napi-rs native core (card #4)

The Rust logic of v1 (`src-tauri/src/*.rs`, 47 modules) ships behind napi,
not Tauri. This folder is the conversion target; `src-tauri/` stays
buildable until the Electron shell reaches parity, then it is deleted.

## Layout (to create when the shell lands)

```
native/
  Cargo.toml            # workspace (resolver v2)
  velum-core/           # runner, provider_*, events, workspace_*, remote,
                        # kanban, memory, bots, plugins, skills, github, updates
  velum-pty/            # pty.rs (portable-pty)
```

## Bring-up (one-time, Node 24 pinned by .node-version)

```powershell
npm i -D @napi-rs/cli electron-builder electron-updater
cd native
mkdir velum-core, velum-pty
npx napi create -p velum-core   # generates build.rs + napi wiring
npx napi build --release --platform
```

## Channel contract (must stay 1:1 with electron/main.ts)

`agent:new|send|stop|destroy`, `pty:spawn|write|resize|kill`,
`kanban:load|save`, `memory:read|write`, `bots:list` — same names as the
Tauri command surface, so renderer services compile unchanged.

## First conversion order (smallest useful proof)

1. `storage` + `preferences` (atomic JSON) → `velum:ping` endpoint.
2. `desktop` equivalents (tray/single-instance) in `electron/main.ts`.
3. `runner` + `events` (the turn lifecycle; highest value, highest care).
4. Everything else per the inventory verdicts (Keep/Evolve).
