import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { providerNames, type Provider } from "../providers";
import { limitLabel, type RateLimits } from "../usage";
import Icon from "./Icon";
import "./ProviderLimits.css";

interface StatusEntry { id: Provider; installed: boolean }
interface OpencodeStats {
  days: number; sessions: number; prompts: number;
  input_tokens: number; output_tokens: number; reasoning_tokens: number;
  cache_read: number; cost: number;
}

/** What limits each provider, in plain language (no invented numbers). */
const CAPS: Record<Provider, string> = {
  muse: "Estimated context; the CLI reports no hard cap. Shown as a percentage only when the provider reports capacity.",
  codex: "Context caps on ChatGPT sign-ins: 272k tokens, or 500k for GPT-6.1 Sol and newer.",
  claude: "Plan usage windows from your signed-in account (5-hour + weekly). Meters below are live when a turn reports them.",
  antigravity: "Context-window capped. Headless denials surface as failed turns with the reason.",
  bonsai: "Local GPU: bounded by the <8GB KV-cache profile and server memory. No account cap.",
  opencode: "Free models run on a rolling limit (HTTP 429 + retry hint in turn errors). Go is $10/mo and Go Plus $40/mo with per-model dollar caps (5-hour 20%, weekly 50%). Usage so far is below.",
  mimo: "Xiaomi MiMo API balance via `mimo providers login` (Flash $0.14 in / $0.28 out, Pro $0.435 in / $0.87 out per 1M tokens, 1M-token context). Errors such as an invalid key surface as failed turns.",
  subq: "Pay-as-you-go API balance (Savant: $0.10 in / $0.50 out per 1M tokens, 4M-token context). No plan windows; a low balance surfaces as an HTTP 402 turn error.",
  sillytavern: "Bounded by the backend connection configured in your local SillyTavern server; Velum adds no cap. A stopped server or rejected login surfaces as a failed turn.",
};

function storedLimits(provider: Provider): RateLimits | null {
  try {
    const raw = localStorage.getItem(`velum-limits-${provider}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RateLimits;
    return parsed && Array.isArray(parsed.windows) ? parsed : null;
  } catch { return null; }
}

function resetTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function StatsRows({ stats }: { stats: OpencodeStats | null }) {
  if (!stats) return <p className="limits-empty">Usage stats unavailable (CLI missing or not started yet).</p>;
  const total = stats.input_tokens + stats.output_tokens + stats.reasoning_tokens;
  return <dl className="limits-stats">
    <div><dt>Sessions</dt><dd>{stats.sessions.toLocaleString()}</dd></div>
    <div><dt>Prompts</dt><dd>{stats.prompts.toLocaleString()}</dd></div>
    <div><dt>Input</dt><dd>{stats.input_tokens.toLocaleString()}</dd></div>
    <div><dt>Output</dt><dd>{stats.output_tokens.toLocaleString()}</dd></div>
    <div><dt>Reasoning</dt><dd>{stats.reasoning_tokens.toLocaleString()}</dd></div>
    <div><dt>Cache read</dt><dd>{stats.cache_read.toLocaleString()}</dd></div>
    <div><dt>Total tokens</dt><dd>{total.toLocaleString()}</dd></div>
    <div><dt>Cost</dt><dd>${stats.cost.toFixed(2)}</dd></div>
  </dl>;
}

export default function ProviderLimits({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<StatusEntry[]>([]);
  const [stats, setStats] = useState<OpencodeStats | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    invoke<StatusEntry[]>("provider_status").then(next => { if (active) setStatus(next); }).catch(() => { if (active) setError("Could not load provider status."); });
    invoke<OpencodeStats>("provider_opencode_stats", { days: 7 }).then(next => { if (active) setStats(next); }).catch(() => { if (active) setStats(null); });
    return () => { active = false; };
  }, []);

  const installed = new Map(status.map(entry => [entry.id, entry.installed]));
  const order: Provider[] = ["muse", "codex", "claude", "antigravity", "bonsai", "opencode", "subq", "mimo", "sillytavern"];

  return <div className="limits-overlay" onClick={onClose}>
    <div className="limits-dialog" role="dialog" aria-label="Provider limits" onClick={(event) => event.stopPropagation()}>
      <header>
        <div><h2>Provider limits</h2><p>What caps each provider, and what you've used so far.</p></div>
        <button type="button" onClick={onClose} aria-label="Close provider limits"><Icon name="close" size={16} /></button>
      </header>
      {error && <p className="limits-error">{error}</p>}
      <div className="limits-grid">
        {order.map((provider) => {
          const limits = provider === "claude" ? storedLimits(provider) : null;
          const isInstalled = installed.get(provider);
          return <article key={provider} className={`limits-card${isInstalled === false ? " missing" : ""}`}>
            <h3>{providerNames[provider]}{isInstalled === false && <span className="limits-missing">CLI not installed</span>}</h3>
            <p>{CAPS[provider]}</p>
            {provider === "claude" && (
              limits && limits.windows.length > 0
                ? limits.windows.map((window) => {
                    const used = window.utilization == null ? null : Math.min(100, Math.max(0, window.utilization * 100));
                    const tone = used == null ? " unknown" : used >= 90 ? " critical" : used >= 75 ? " warning" : "";
                    return <div key={window.name} className="limits-window">
                      <div><span>{limitLabel(window.name)} window</span><strong>{used == null ? "Not reported" : `${Math.round(used)}% used`}</strong></div>
                      <div className={`limits-meter${tone}`} aria-hidden="true"><span style={{ width: `${used ?? 0}%` }} /></div>
                      {window.resets_at != null && <p>Resets {resetTime(window.resets_at)}</p>}
                    </div>;
                  })
                : <p className="limits-empty">No plan windows reported yet this session — start a Claude turn to populate.</p>
            )}
            {provider === "opencode" && <StatsRows stats={stats} />}
          </article>;
        })}
      </div>
      <p className="limits-foot">Caps are informational. Providers' own billing, plan pages, and turn errors remain authoritative.</p>
    </div>
  </div>;
}
