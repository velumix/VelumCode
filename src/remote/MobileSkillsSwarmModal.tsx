import { useCallback, useEffect, useState } from "react";
import Icon from "../components/Icon";
import type { InstalledSkill } from "../skills";
import type { BotProfile } from "../bots";

export interface SessionSkillsPayload {
  installed: InstalledSkill[];
  selected: string[];
}

const SWARM_BUILTIN_TARGETS: { id: string; label: string; detail: string }[] = [
  { id: "bonsai-fast", label: "Bonsai 2 4B · Fast", detail: "Fast secondary GPU worker" },
  { id: "bonsai", label: "Bonsai 2 27B · Local", detail: "Deep local reasoning & tools" },
  { id: "codex", label: "Codex", detail: "OpenAI Codex CLI worker" },
  { id: "claude", label: "Claude Code", detail: "Anthropic Claude CLI worker" },
  { id: "antigravity", label: "Antigravity", detail: "Google Gemini / Agy CLI worker" },
  { id: "muse", label: "Muse", detail: "Velum Muse CLI worker" },
  { id: "opencode", label: "OpenCode", detail: "Multi-model CLI worker" },
  { id: "mimo", label: "MiMo Code", detail: "Xiaomi MiMo CLI worker" },
];

interface Props {
  initialTab?: "skills" | "swarm" | undefined;
  canControl: boolean;
  bots: BotProfile[];
  swarmEnabled: boolean;
  swarmTargets: string[];
  loadSkills: () => Promise<SessionSkillsPayload>;
  saveSkills: (body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  enableSwarmBridge: () => Promise<unknown>;
  onChangeSwarm: (enabled: boolean, targets: string[]) => void;
  onInsertPrompt: (prefix: string) => void;
  onClose: () => void;
}

export default function MobileSkillsSwarmModal({
  initialTab = "skills",
  canControl,
  bots,
  swarmEnabled,
  swarmTargets,
  loadSkills,
  saveSkills,
  enableSwarmBridge,
  onChangeSwarm,
  onInsertPrompt,
  onClose,
}: Props) {
  const [tab, setTab] = useState<"skills" | "swarm">(initialTab);
  const [installed, setInstalled] = useState<InstalledSkill[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await loadSkills();
      setInstalled(data.installed ?? []);
      setSelected(data.selected ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [loadSkills]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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

  const toggleSkillForChat = async (id: string) => {
    if (!canControl || busy) return;
    const next = selected.includes(id)
      ? selected.filter((item) => item !== id)
      : [...selected, id].slice(0, 8);
    setBusy(true);
    setError("");
    try {
      const res = await saveSkills({ action: "select", skill_ids: next });
      setSelected(Array.isArray(res.selected) ? (res.selected as string[]) : next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleSkillGlobal = async (id: string, enabled: boolean) => {
    if (!canControl || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await saveSkills({ action: "enable", id, enabled });
      if (Array.isArray(res.installed)) {
        setInstalled(res.installed as InstalledSkill[]);
      } else {
        await refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleSwarmMaster = async (nextEnabled: boolean) => {
    onChangeSwarm(nextEnabled, swarmTargets);
    if (nextEnabled && canControl) {
      try {
        await enableSwarmBridge();
      } catch {
        // Non-fatal: prompt roster header still enables delegation.
      }
    }
  };

  const toggleTarget = (id: string) => {
    const next = swarmTargets.includes(id)
      ? swarmTargets.filter((t) => t !== id)
      : [...swarmTargets, id];
    onChangeSwarm(swarmEnabled, next);
  };

  const enabledBots = bots.filter((b) => b.enabled);

  return (
    <div
      className="phone-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section className="phone-new-chat" role="dialog" aria-modal="true" aria-label="Skills & Swarm">
        <header className="phone-new-chat-head">
          <div>
            <h2>Skills &amp; Swarm</h2>
            <p>Attach instruction packs or delegate across multiple models</p>
          </div>
          <button type="button" className="phone-icon-button" aria-label="Close Skills & Swarm" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="phone-new-chat-body">
          <div className="phone-picker-tabs" role="tablist" aria-label="Skills and Swarm tabs">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "skills"}
              className={tab === "skills" ? "active" : ""}
              onClick={() => setTab("skills")}
            >
              Skills ({selected.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "swarm"}
              className={tab === "swarm" ? "active" : ""}
              onClick={() => setTab("swarm")}
            >
              Swarm {swarmEnabled ? `· ON (${swarmTargets.length || "Auto"})` : ""}
            </button>
          </div>

          {error && <div className="phone-error" role="alert">{error}</div>}

          {tab === "skills" && (
            <div className="phone-picker-list">
              {loading && installed.length === 0 ? (
                <p className="phone-picker-empty">Loading installed skills…</p>
              ) : installed.length === 0 ? (
                <p className="phone-picker-empty">No skills installed on desktop yet. Install skills in desktop Skills panel and they will appear here.</p>
              ) : (
                installed.map((item) => {
                  const active = selected.includes(item.manifest.id);
                  return (
                    <div key={item.manifest.id} className={`phone-provider-card${active ? " active-card" : ""}`}>
                      <div className="phone-provider-head">
                        <div>
                          <strong>{item.manifest.name}</strong>
                          <small>{item.manifest.description}</small>
                        </div>
                        <span className={`phone-provider-pill ${active ? "ok" : ""}`}>
                          {!item.enabled ? "Disabled" : active ? "Active" : "Available"}
                        </span>
                      </div>
                      {canControl && (
                        <div className="phone-provider-actions">
                          <button
                            type="button"
                            className="phone-action-btn"
                            disabled={busy || !item.enabled}
                            onClick={() => void toggleSkillForChat(item.manifest.id)}
                          >
                            {active ? "Remove from chat" : "Use in this chat"}
                          </button>
                          <button
                            type="button"
                            className="phone-action-btn"
                            disabled={busy}
                            onClick={() => void toggleSkillGlobal(item.manifest.id, !item.enabled)}
                          >
                            {item.enabled ? "Disable" : "Enable"}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === "swarm" && (
            <div className="phone-picker-list">
              <div className="phone-provider-card">
                <div className="phone-provider-head">
                  <div>
                    <strong>Multi-Provider Swarm</strong>
                    <small>Automatically delegate parallel subtasks across desktop CLIs &amp; bots</small>
                  </div>
                  <button
                    type="button"
                    className={`phone-action-btn${swarmEnabled ? " phone-yolo-btn on" : ""}`}
                    aria-pressed={swarmEnabled}
                    disabled={!canControl}
                    onClick={() => void toggleSwarmMaster(!swarmEnabled)}
                  >
                    {swarmEnabled ? "Swarm ON" : "Enable Swarm"}
                  </button>
                </div>
              </div>

              <span className="phone-picker-label">Preferred worker targets</span>
              <div className="phone-provider-grid">
                {SWARM_BUILTIN_TARGETS.map((target) => {
                  const picked = swarmTargets.includes(target.id);
                  return (
                    <button
                      key={target.id}
                      type="button"
                      className={`phone-provider-mini phone-swarm-chip${picked ? " selected" : ""}`}
                      aria-pressed={picked}
                      disabled={!canControl}
                      onClick={() => toggleTarget(target.id)}
                    >
                      <span>{target.label}</span>
                      <small className={picked ? "ok" : ""}>{picked ? "Selected" : target.detail}</small>
                    </button>
                  );
                })}
                {enabledBots.map((bot) => {
                  const picked = swarmTargets.includes(bot.name);
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      className={`phone-provider-mini phone-swarm-chip${picked ? " selected" : ""}`}
                      aria-pressed={picked}
                      disabled={!canControl}
                      onClick={() => toggleTarget(bot.name)}
                    >
                      <span>{bot.name}</span>
                      <small className={picked ? "ok" : ""}>{picked ? "Selected bot" : bot.role || bot.provider}</small>
                    </button>
                  );
                })}
              </div>

              {canControl && (
                <>
                  <span className="phone-picker-label">Quick swarm templates</span>
                  <div className="phone-provider-actions">
                    <button
                      type="button"
                      className="phone-action-btn"
                      onClick={() => {
                        void toggleSwarmMaster(true);
                        onInsertPrompt("/swarm Split this into parallel subtasks across workers and synthesize the results:\n");
                        onClose();
                      }}
                    >
                      Parallel Swarm
                    </button>
                    <button
                      type="button"
                      className="phone-action-btn"
                      onClick={() => {
                        void toggleSwarmMaster(true);
                        onInsertPrompt("/swarm Run a multi-model code review checking security, bugs, and tests on:\n");
                        onClose();
                      }}
                    >
                      Multi-model review
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
