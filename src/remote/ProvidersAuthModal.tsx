import { useEffect, useRef, useState } from "react";
import Icon from "../components/Icon";

export interface ClaudeStatus {
  loggedIn: boolean;
  authMethod?: string | null;
  apiProvider?: string | null;
  email?: string | null;
  orgName?: string | null;
  subscriptionType?: string | null;
}

export interface ProvidersAuthOverview {
  claude?: { installed: boolean; status: ClaudeStatus | null };
  antigravity?: { installed: boolean };
  codex?: { installed: boolean };
  bonsai?: { installed: boolean };
  muse?: { installed: boolean };
  opencode?: { installed: boolean };
  mimo?: { installed: boolean };
}

interface LoginSnapshot {
  phase: "starting" | "browser" | "code" | "verifying" | "complete" | "error" | "cancelled";
  url: string | null;
  message: string;
}

interface Props {
  canControl: boolean;
  loadOverview: () => Promise<ProvidersAuthOverview>;
  runAction: <T>(body: Record<string, unknown>) => Promise<T>;
  onClose: () => void;
}

export default function ProvidersAuthModal({
  canControl,
  loadOverview,
  runAction,
  onClose,
}: Props) {
  const [overview, setOverview] = useState<ProvidersAuthOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [claudeMode, setClaudeMode] = useState<"claudeai" | "console">("claudeai");
  const [claudeSnap, setClaudeSnap] = useState<LoginSnapshot | null>(null);
  const [agySnap, setAgySnap] = useState<LoginSnapshot | null>(null);
  const [agyCode, setAgyCode] = useState("");
  const activeLoginRef = useRef<{ provider: "claude" | "antigravity"; id: string } | null>(null);
  const pollTimerRef = useRef<number | undefined>(undefined);

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      setOverview(await loadOverview());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    return () => {
      clearTimeout(pollTimerRef.current);
      const current = activeLoginRef.current;
      if (current) {
        void runAction({
          action: current.provider === "claude" ? "claude_cancel" : "antigravity_cancel",
          id: current.id,
        }).catch(() => {});
      }
    };
  }, []);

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

  const cancelActiveLogin = async () => {
    clearTimeout(pollTimerRef.current);
    const current = activeLoginRef.current;
    activeLoginRef.current = null;
    if (current) {
      await runAction({
        action: current.provider === "claude" ? "claude_cancel" : "antigravity_cancel",
        id: current.id,
      }).catch(() => {});
    }
  };

  const startClaudeLogin = async () => {
    if (!canControl || busy) return;
    setBusy(true);
    setError("");
    await cancelActiveLogin();
    const id = crypto.randomUUID();
    activeLoginRef.current = { provider: "claude", id };
    setClaudeSnap({ phase: "starting", url: null, message: "Starting Claude sign-in on desktop…" });
    try {
      await runAction({ action: "claude_start", id, mode: claudeMode });
      const poll = async () => {
        if (activeLoginRef.current?.id !== id) return;
        try {
          const snap = await runAction<LoginSnapshot>({ action: "claude_status", id });
          if (activeLoginRef.current?.id !== id) return;
          setClaudeSnap(snap);
          if (snap.phase === "complete") {
            activeLoginRef.current = null;
            void refresh();
            return;
          }
          if (snap.phase === "error" || snap.phase === "cancelled") {
            activeLoginRef.current = null;
            return;
          }
          pollTimerRef.current = window.setTimeout(() => void poll(), 900);
        } catch (e) {
          if (activeLoginRef.current?.id === id) {
            activeLoginRef.current = null;
            setClaudeSnap({ phase: "error", url: null, message: e instanceof Error ? e.message : String(e) });
          }
        }
      };
      void poll();
    } catch (e) {
      activeLoginRef.current = null;
      setClaudeSnap({ phase: "error", url: null, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const logoutClaude = async () => {
    if (!canControl || busy) return;
    setBusy(true);
    setError("");
    try {
      await runAction({ action: "claude_logout" });
      setClaudeSnap(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const startAgyLogin = async () => {
    if (!canControl || busy) return;
    setBusy(true);
    setError("");
    setAgyCode("");
    await cancelActiveLogin();
    const id = crypto.randomUUID();
    activeLoginRef.current = { provider: "antigravity", id };
    setAgySnap({ phase: "starting", url: null, message: "Starting Google sign-in for Antigravity…" });
    try {
      await runAction({ action: "antigravity_start", id });
      const poll = async () => {
        if (activeLoginRef.current?.id !== id) return;
        try {
          const snap = await runAction<LoginSnapshot>({ action: "antigravity_status", id });
          if (activeLoginRef.current?.id !== id) return;
          setAgySnap(snap);
          if (snap.phase === "complete") {
            activeLoginRef.current = null;
            void refresh();
            return;
          }
          if (snap.phase === "error" || snap.phase === "cancelled") {
            activeLoginRef.current = null;
            return;
          }
          pollTimerRef.current = window.setTimeout(() => void poll(), 900);
        } catch (e) {
          if (activeLoginRef.current?.id === id) {
            activeLoginRef.current = null;
            setAgySnap({ phase: "error", url: null, message: e instanceof Error ? e.message : String(e) });
          }
        }
      };
      void poll();
    } catch (e) {
      activeLoginRef.current = null;
      setAgySnap({ phase: "error", url: null, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const submitAgyCode = async () => {
    const current = activeLoginRef.current;
    if (!canControl || !current || current.provider !== "antigravity" || !agyCode.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await runAction({ action: "antigravity_submit", id: current.id, code: agyCode.trim() });
      setAgyCode("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const claude = overview?.claude;
  const claudeLoggedIn = !!claude?.status?.loggedIn;
  const claudeSub = [claude?.status?.email, claude?.status?.subscriptionType || claude?.status?.authMethod]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className="phone-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section className="phone-new-chat" role="dialog" aria-modal="true" aria-label="Providers & sign-in">
        <header className="phone-new-chat-head">
          <div>
            <h2>Providers &amp; sign-in</h2>
            <p>Check desktop CLI authentication and reconnect expired sessions</p>
          </div>
          <button type="button" className="phone-icon-button" aria-label="Close providers" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="phone-new-chat-body">
          {loading && !overview && <p className="phone-picker-empty">Checking desktop providers…</p>}

          {/* Claude Card */}
          <div className="phone-provider-card">
            <div className="phone-provider-head">
              <div>
                <strong>Claude Code</strong>
                <small>
                  {!claude?.installed
                    ? "CLI not installed on desktop"
                    : claudeLoggedIn
                      ? claudeSub || "Signed in"
                      : "OAuth expired or signed out"}
                </small>
              </div>
              <span className={`phone-provider-pill ${claudeLoggedIn ? "ok" : "warn"}`}>
                {!claude?.installed ? "Missing" : claudeLoggedIn ? "Connected" : "Sign-in needed"}
              </span>
            </div>

            {claude?.installed && canControl && (
              <>
                <div className="phone-picker-tabs" role="group" aria-label="Claude account type">
                  <button
                    type="button"
                    className={claudeMode === "claudeai" ? "active" : ""}
                    onClick={() => setClaudeMode("claudeai")}
                  >
                    Claude Pro / Max
                  </button>
                  <button
                    type="button"
                    className={claudeMode === "console" ? "active" : ""}
                    onClick={() => setClaudeMode("console")}
                  >
                    API Console
                  </button>
                </div>

                <div className="phone-provider-actions">
                  <button
                    type="button"
                    className="phone-action-btn"
                    disabled={busy}
                    onClick={() => void startClaudeLogin()}
                  >
                    <Icon name="shield" size={14} />
                    <span>{claudeLoggedIn ? "Refresh sign-in" : "Sign in on desktop"}</span>
                  </button>
                  {claudeLoggedIn && (
                    <button
                      type="button"
                      className="phone-action-btn"
                      disabled={busy}
                      onClick={() => void logoutClaude()}
                    >
                      <span>Sign out</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="phone-action-btn"
                    disabled={loading}
                    onClick={() => void refresh()}
                  >
                    <Icon name="reset" size={14} />
                    <span>Check</span>
                  </button>
                </div>

                {claudeSnap && (
                  <div className={`phone-auth-status ${claudeSnap.phase === "error" ? "err" : ""}`} role="status">
                    <p>{claudeSnap.message}</p>
                    {claudeSnap.phase === "browser" && (
                      <small>Claude Code opened the sign-in tab on your desktop browser (Anthropic requires its localhost callback).</small>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Antigravity Card */}
          <div className="phone-provider-card">
            <div className="phone-provider-head">
              <div>
                <strong>Antigravity (Gemini)</strong>
                <small>{overview?.antigravity?.installed ? "Installed · supports phone browser OAuth" : "CLI not installed"}</small>
              </div>
              <span className={`phone-provider-pill ${overview?.antigravity?.installed ? "ok" : "warn"}`}>
                {overview?.antigravity?.installed ? "Ready" : "Missing"}
              </span>
            </div>

            {overview?.antigravity?.installed && canControl && (
              <>
                <div className="phone-provider-actions">
                  <button
                    type="button"
                    className="phone-action-btn"
                    disabled={busy}
                    onClick={() => void startAgyLogin()}
                  >
                    <Icon name="sparkles" size={14} />
                    <span>Sign in / switch Google account</span>
                  </button>
                </div>

                {agySnap && (
                  <div className={`phone-auth-status ${agySnap.phase === "error" ? "err" : ""}`} role="status">
                    <p>{agySnap.message}</p>
                    {agySnap.url && (
                      <a
                        className="phone-auth-link"
                        href={agySnap.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open Google Sign-In in phone browser ↗
                      </a>
                    )}
                    {agySnap.phase === "code" && (
                      <form
                        className="phone-auth-code-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void submitAgyCode();
                        }}
                      >
                        <input
                          type="text"
                          aria-label="Google authorization code"
                          placeholder="Paste authorization code from Google…"
                          value={agyCode}
                          onChange={(e) => setAgyCode(e.target.value)}
                          autoComplete="off"
                        />
                        <button type="submit" disabled={busy || !agyCode.trim()}>
                          Verify
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Other installed desktop CLIs */}
          <div className="phone-provider-grid">
            {(
              [
                ["Codex", overview?.codex?.installed],
                ["Bonsai", overview?.bonsai?.installed],
                ["Muse", overview?.muse?.installed],
                ["OpenCode", overview?.opencode?.installed],
                ["MiMo Code", overview?.mimo?.installed],
              ] as const
            ).map(([label, ok]) => (
              <div key={label} className="phone-provider-mini">
                <span>{label}</span>
                <small className={ok ? "ok" : ""}>{ok ? "Installed" : "Not found"}</small>
              </div>
            ))}
          </div>

          {error && <div className="phone-error" role="alert">{error}</div>}
        </div>
      </section>
    </div>
  );
}
