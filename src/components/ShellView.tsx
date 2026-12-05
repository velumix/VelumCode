import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { usePreferences } from "../preferences";
import { codeFonts, terminalTheme } from "../appearance";
import type { PtyStatus } from "./TerminalView";
import Icon from "./Icon";
import "./ShellView.css";

export type ShellKind = "auto" | "pwsh" | "powershell" | "cmd";

const SHELLS: { id: ShellKind; label: string }[] = [
  { id: "auto", label: "Auto (PowerShell 7 first)" },
  { id: "pwsh", label: "PowerShell 7 (pwsh)" },
  { id: "powershell", label: "Windows PowerShell" },
  { id: "cmd", label: "Command Prompt (cmd)" },
];

interface ShellViewProps {
  sessionId: string;
  active: boolean;
  /** Bump to tear down the session and spawn a fresh one. */
  sessionKey: number;
  workspace?: string;
  onStatus: (sessionId: string, status: PtyStatus) => void;
}

/**
 * A real user shell in the workspace — not a provider CLI. Keystrokes and
 * paste are forwarded to the PTY byte-for-byte, so Windows paths, quotes and
 * backslashes reach the shell exactly as typed.
 */
export default function ShellView({ sessionId, active, sessionKey, workspace, onStatus }: ShellViewProps) {
  const { settings, systemDark } = usePreferences();
  const appearanceRef = useRef({ settings, systemDark });
  appearanceRef.current = { settings, systemDark };
  const containerRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<{ id: string; term: Terminal; fit: FitAddon } | null>(null);
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;
  const killRef = useRef<Promise<unknown>>(Promise.resolve());
  const [shell, setShell] = useState<ShellKind>("auto");
  const shellRef = useRef(shell);
  shellRef.current = shell;
  const [epoch, setEpoch] = useState(0);
  const [backend, setBackend] = useState("");

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let disposed = false;
    let spawned = false;
    let exited = false;
    const nativeId = `${sessionId}-shell-${crypto.randomUUID()}`;
    const { settings: initial, systemDark: initialDark } = appearanceRef.current;
    const term = new Terminal({
      cursorBlink: initial.terminalBlink && initial.motion !== "reduced" && !matchMedia("(prefers-reduced-motion: reduce)").matches,
      cursorStyle: initial.terminalCursor,
      fontFamily: codeFonts[initial.codeFont],
      fontSize: initial.terminalFontSize,
      lineHeight: initial.terminalLineHeight,
      scrollback: initial.terminalScrollback,
      theme: terminalTheme(initial, initialDark),
    });

    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(
      new WebLinksAddon((_event, uri) => {
        openUrl(uri).catch(() => {});
      }),
    );
    term.open(el);
    fit.fit();
    liveRef.current = { id: nativeId, term, fit };

    const unlistens: Array<() => void> = [];
    const setStatus = (s: PtyStatus) => {
      if (!disposed) statusRef.current(sessionId, s);
    };
    setStatus({ kind: "starting" });

    const setup = (async () => {
      try {
        await killRef.current;
        if (disposed) return;
        unlistens.push(
          await listen<{ id: string; data: string }>("pty-data", (e) => {
            if (!disposed && e.payload.id === nativeId) term.write(e.payload.data);
          }),
        );
        if (disposed) return;
        unlistens.push(
          await listen<{ id: string; code: number | null }>("pty-exit", (e) => {
            if (e.payload.id === nativeId) {
              exited = true;
              setStatus({ kind: "exited", code: e.payload.code });
              term.writeln("\r\n\x1b[90mShell exited. Restart to open a new one.\x1b[0m");
            }
          }),
        );
        if (disposed) return;
        const info = await invoke<{ id: string; backend: string }>("shell_spawn", {
          id: nativeId,
          workspace,
          shell: shellRef.current,
          cols: Math.max(1, term.cols),
          rows: Math.max(1, term.rows),
        });
        spawned = true;
        if (!disposed) setBackend(info.backend);
        if (!exited) setStatus({ kind: "running", backend: info.backend });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setStatus({ kind: "error", message });
        term.writeln(`\r\n\x1b[31m${message}\x1b[0m`);
        term.writeln("\x1b[90mUse Restart to try again.\x1b[0m");
      }
    })();

    // Raw forwarding: no escaping, quoting, or re-encoding of user input.
    term.onData((data) => {
      if (spawned && !disposed && !exited) invoke("pty_write", { id: nativeId, data }).catch(() => {});
    });

    const ro = new ResizeObserver(() => {
      if (disposed || !spawned || !el.clientWidth || !el.clientHeight) return;
      try {
        fit.fit();
        invoke("pty_resize", {
          id: nativeId,
          cols: Math.max(1, term.cols),
          rows: Math.max(1, term.rows),
        }).catch(() => {});
      } catch {
        // Resize during teardown; safe to ignore.
      }
    });
    ro.observe(el);

    return () => {
      disposed = true;
      ro.disconnect();
      for (const unlisten of unlistens) unlisten();
      liveRef.current = null;
      term.dispose();
      killRef.current = setup.then(async () => {
        for (const unlisten of unlistens) unlisten();
        await invoke("pty_kill", { id: nativeId });
      }).catch(() => {});
    };
  }, [sessionId, sessionKey, workspace, epoch]);

  // Appearance changes apply in place, like the provider terminal.
  useEffect(() => {
    const live = liveRef.current;
    if (!live) return;
    live.term.options.theme = terminalTheme(settings, systemDark);
    live.term.options.fontFamily = codeFonts[settings.codeFont];
    live.term.options.fontSize = settings.terminalFontSize;
    live.term.options.lineHeight = settings.terminalLineHeight;
    live.term.options.scrollback = settings.terminalScrollback;
    live.term.options.cursorStyle = settings.terminalCursor;
  }, [settings, systemDark]);

  // Hidden tabs have no layout box; refit once visible.
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      const live = liveRef.current;
      if (!live) return;
      try {
        live.fit.fit();
        invoke("pty_resize", {
          id: live.id,
          cols: Math.max(1, live.term.cols),
          rows: Math.max(1, live.term.rows),
        }).catch(() => {});
      } catch {
        // Tearing down; safe to ignore.
      }
      live.term.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, sessionId]);

  return (
    <div className={active ? "shell-wrap" : "shell-wrap hidden"}>
      <div className="shell-bar">
        <label>
          Shell
          <select
            aria-label="Shell program"
            value={shell}
            onChange={(e) => setShell(e.target.value as ShellKind)}
          >
            {SHELLS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => setEpoch((v) => v + 1)}
          title="Restart this shell (applies the selected shell program)"
        >
          <Icon name="reset" size={14} />
          Restart shell
        </button>
        {backend && <span className="shell-backend" title={backend}>{backend}</span>}
        <span className="shell-hint">Runs in your workspace. Input is sent exactly as typed.</span>
      </div>
      <div ref={containerRef} className="shell-host" />
    </div>
  );
}
