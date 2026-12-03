import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "../components/Icon";

export interface RemoteTerminalSnapshot {
  open: boolean;
  running: boolean;
  mode: string;
  cols: number;
  rows: number;
  seq: number;
  screen: string;
  cursor_row: number;
  cursor_col: number;
  chunks: [number, string][];
  exit_code: number | null;
}

interface Props {
  workspaceName: string;
  providerLabel: string;
  canControl: boolean;
  pollTerminal: (after: number) => Promise<RemoteTerminalSnapshot>;
  runAction: <T>(body: Record<string, unknown>) => Promise<T>;
  onClose: () => void;
}

const QUICK_KEYS: { label: string; data: string; title: string }[] = [
  { label: "Ctrl+C", data: "\x03", title: "Interrupt running command" },
  { label: "Ctrl+D", data: "\x04", title: "Send EOF" },
  { label: "Esc", data: "\x1b", title: "Escape" },
  { label: "Tab", data: "\t", title: "Autocomplete" },
  { label: "↑", data: "\x1b[A", title: "Previous command" },
  { label: "↓", data: "\x1b[B", title: "Next command" },
  { label: "Enter", data: "\r", title: "Send Enter" },
];

export default function MobileTerminalModal({
  workspaceName,
  providerLabel,
  canControl,
  pollTerminal,
  runAction,
  onClose,
}: Props) {
  const [snap, setSnap] = useState<RemoteTerminalSnapshot | null>(null);
  const [mode, setMode] = useState<"shell" | "provider">("shell");
  const [cmdInput, setCmdInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);
  const screenRef = useRef<HTMLPreElement>(null);

  const poll = useCallback(async () => {
    try {
      const next = await pollTerminal(seqRef.current);
      seqRef.current = next.seq;
      setSnap(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [pollTerminal]);

  const openTerminal = useCallback(
    async (targetMode: "shell" | "provider") => {
      if (!canControl) return;
      setBusy(true);
      setError("");
      setMode(targetMode);
      seqRef.current = 0;
      try {
        const next = await runAction<RemoteTerminalSnapshot>({
          action: "open",
          mode: targetMode,
          cols: 92,
          rows: 26,
        });
        seqRef.current = next.seq;
        setSnap(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [canControl, runAction],
  );

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const initial = await pollTerminal(0);
        if (!active) return;
        seqRef.current = initial.seq;
        setSnap(initial);
        if (!initial.open && canControl) {
          await openTerminal("shell");
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void init();
    const timer = window.setInterval(() => {
      if (active) void poll();
    }, 400);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [canControl, openTerminal, poll, pollTerminal]);

  useEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [snap?.screen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sendRaw = async (data: string) => {
    if (!canControl) return;
    setError("");
    try {
      await runAction({ action: "write", data });
      window.setTimeout(() => void poll(), 120);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const sendCommand = async () => {
    if (!canControl) return;
    const payload = `${cmdInput}\r`;
    setCmdInput("");
    await sendRaw(payload);
  };

  const closeTerminal = async () => {
    if (!canControl) return;
    setBusy(true);
    try {
      await runAction({ action: "close" });
      await poll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="phone-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section className="phone-new-chat phone-terminal-modal" role="dialog" aria-modal="true" aria-label="Desktop terminal">
        <header className="phone-new-chat-head">
          <div>
            <h2>Terminal · {workspaceName}</h2>
            <p>
              {snap?.running
                ? `Live desktop PTY (${snap.mode === "shell" ? "Shell" : snap.mode})`
                : snap?.open
                  ? `Exited${snap.exit_code !== null ? ` (code ${snap.exit_code})` : ""}`
                  : "Not running"}
            </p>
          </div>
          <button type="button" className="phone-icon-button" aria-label="Close terminal" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="phone-new-chat-body phone-terminal-body">
          {canControl && (
            <div className="phone-git-toolbar">
              <div className="phone-picker-tabs" role="group" aria-label="Terminal mode">
                <button
                  type="button"
                  className={mode === "shell" ? "active" : ""}
                  disabled={busy}
                  onClick={() => void openTerminal("shell")}
                >
                  Shell
                </button>
                <button
                  type="button"
                  className={mode === "provider" ? "active" : ""}
                  disabled={busy}
                  onClick={() => void openTerminal("provider")}
                >
                  {providerLabel} CLI
                </button>
              </div>
              <div className="phone-git-sync-btns">
                <button type="button" className="phone-action-btn" disabled={busy} onClick={() => void openTerminal(mode)}>
                  Restart
                </button>
                {snap?.running && (
                  <button type="button" className="phone-action-btn" disabled={busy} onClick={() => void closeTerminal()}>
                    Stop
                  </button>
                )}
              </div>
            </div>
          )}

          {error && <div className="phone-error" role="alert">{error}</div>}

          <pre className="phone-terminal-screen" ref={screenRef} aria-label="Terminal output">
            {snap?.screen?.trimEnd() || (snap?.running ? "Connecting to desktop shell…" : "Tap Shell or CLI above to launch a live desktop terminal.")}
          </pre>

          {canControl && (
            <>
              <div className="phone-term-keys" role="toolbar" aria-label="Terminal keys">
                {QUICK_KEYS.map((k) => (
                  <button
                    key={k.label}
                    type="button"
                    title={k.title}
                    disabled={!snap?.running}
                    onClick={() => void sendRaw(k.data)}
                  >
                    {k.label}
                  </button>
                ))}
              </div>

              <form
                className="phone-git-commit-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendCommand();
                }}
              >
                <input
                  type="text"
                  aria-label="Terminal command"
                  placeholder="Type a command (e.g. git status, claude auth login)…"
                  value={cmdInput}
                  onChange={(e) => setCmdInput(e.target.value)}
                  disabled={!snap?.running}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <button type="submit" disabled={!snap?.running}>
                  Run
                </button>
              </form>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
