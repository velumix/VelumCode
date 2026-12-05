import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import Icon, { VelumMark } from "./Icon";
import "./AntigravityLogin.css";
import "./SubQLogin.css";

export interface SubQKeyStatus {
  configured: boolean;
  source: "settings" | "env" | "none";
}

/**
 * SubQ is API-key auth, unlike the CLI sign-ins: Velum verifies the pasted
 * key against api.subq.ai, then stores it in its own app-config folder and
 * passes it only to the SubQ bridge process. It never enters localStorage,
 * the repo, or logs.
 */
export default function SubQLogin({ onClose, onKeyChanged }: { onClose: () => void; onKeyChanged?: (status: SubQKeyStatus | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<SubQKeyStatus | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const refresh = async () => {
    try {
      const next = await invoke<SubQKeyStatus>("subq_key_status");
      setStatus(next);
      onKeyChanged?.(next);
      return next;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    void refresh();
    return () => { element?.close(); if (previous?.isConnected) previous.focus(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    if (busy || !key.trim()) return;
    setBusy(true); setError(""); setSaved(false);
    try {
      const next = await invoke<SubQKeyStatus>("subq_key_save", { key });
      setStatus(next);
      onKeyChanged?.(next);
      setKey("");
      setSaved(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    if (busy) return;
    setBusy(true); setError(""); setSaved(false);
    try {
      const next = await invoke<SubQKeyStatus>("subq_key_clear");
      setStatus(next);
      onKeyChanged?.(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const viaEnv = status?.source === "env";

  return <dialog ref={dialog} className="auth-dialog" aria-labelledby="auth-title" onCancel={onClose}>
    <button className="auth-close" aria-label="Close SubQ API key" onClick={onClose}><Icon name="close" /></button>
    <VelumMark size={48} />
    <span className="auth-eyebrow">YOUR PROVIDERS</span>
    <h2 id="auth-title">{status?.configured ? "SubQ is connected." : "Connect SubQ"}</h2>
    <p className="auth-description">{viaEnv
      ? "A SUBQ_API_KEY environment variable is set, so Velum uses that key. A key saved here is used only when the variable is absent."
      : status?.configured
        ? "Your SubQ API key is saved in Velum's app settings on this device. Paste a new key to replace it, or remove it."
        : "Paste your SubQ API key. Velum checks it against api.subq.ai before saving, and passes it only to the SubQ bridge process."}</p>
    <div className="auth-status" role="status">{status == null ? "Checking for a saved key…" : status.configured ? `Connected · key from ${viaEnv ? "SUBQ_API_KEY env" : "Velum settings"}` : "No API key saved yet."}</div>
    <label className="subq-key-label" htmlFor="subq-key-input">SubQ API key</label>
    <input
      id="subq-key-input"
      className="subq-key-input"
      type="password"
      autoComplete="off"
      spellCheck={false}
      placeholder="Paste your key from console.subq.ai"
      value={key}
      disabled={busy}
      onChange={(event) => setKey(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter") void save(); }}
    />
    {saved && <p className="auth-status complete" role="status">Key verified and saved. SubQ is ready.</p>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    <div className="auth-actions">
      <button onClick={onClose}>Cancel</button>
      <button disabled={busy || !key.trim()} onClick={() => void save()}>{busy ? "Checking…" : status?.configured ? "Replace key" : "Save key"}</button>
      {status?.configured && !viaEnv && <button disabled={busy} onClick={() => void clear()}>Remove key</button>}
      <button disabled={busy} onClick={() => void openUrl("https://console.subq.ai/api-keys").catch(() => {})}>Get a key</button>
    </div>
    <p className="auth-footnote">Usage is billed by SubQ to your API account (Savant: $0.10 in / $0.50 out per 1M tokens). Velum stores the key only in its app-config folder on this device.</p>
  </dialog>;
}
