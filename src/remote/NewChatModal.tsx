import { useEffect, useMemo, useState } from "react";
import type { BotProfile } from "../bots";
import BotAvatar from "../components/BotAvatar";
import Icon from "../components/Icon";
import { providerNames, type Provider } from "../providers";

export interface ProjectEntry {
  path: string;
  name: string;
  parent?: string;
  is_git: boolean;
  active_sessions: number;
}

export interface ProjectRoot {
  name: string;
  path: string;
}

export interface ProjectsResponse {
  recent: ProjectEntry[];
  roots: ProjectRoot[];
  current_path: string | null;
  parent_path: string | null;
  folders: ProjectEntry[];
}

interface Props {
  initialWorkspace?: string | undefined;
  initialProvider?: Provider | undefined;
  initialBotId?: string | undefined;
  bots: BotProfile[];
  loadProjects: (path?: string) => Promise<ProjectsResponse>;
  onCreate: (args: { workspace: string; provider?: Provider; bot_id?: string }) => Promise<void>;
  onClose: () => void;
}

const PROVIDERS: Provider[] = ["antigravity", "claude", "codex", "bonsai", "muse", "opencode", "subq", "mimo"];

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

export default function NewChatModal({
  initialWorkspace,
  initialProvider,
  initialBotId,
  bots,
  loadProjects,
  onCreate,
  onClose,
}: Props) {
  const [tab, setTab] = useState<"recent" | "browse">("recent");
  const [data, setData] = useState<ProjectsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [workspace, setWorkspace] = useState(initialWorkspace || "");
  const [botId, setBotId] = useState(initialBotId || "");
  const [provider, setProvider] = useState<Provider>(initialProvider || "antigravity");

  const enabledBots = useMemo(() => bots.filter((b) => b.enabled), [bots]);

  const fetchDir = async (dirPath?: string) => {
    setLoading(true);
    setError("");
    try {
      const next = await loadProjects(dirPath);
      setData(next);
      if (!workspace && next.recent[0]) {
        setWorkspace(next.recent[0].path);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchDir();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const needle = query.trim().toLowerCase();
  const filteredRecent = useMemo(() => {
    const list = data?.recent || [];
    if (!needle) return list;
    return list.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        item.path.toLowerCase().includes(needle),
    );
  }, [data?.recent, needle]);

  const filteredFolders = useMemo(() => {
    const list = data?.folders || [];
    if (!needle) return list;
    return list.filter((item) => item.name.toLowerCase().includes(needle));
  }, [data?.folders, needle]);

  const selectedBot = enabledBots.find((b) => b.id === botId);
  const actorLabel = selectedBot ? selectedBot.name : providerNames[provider];

  const handleOpenBrowse = () => {
    setTab("browse");
    if (!data?.current_path) {
      const seed = data?.roots[0]?.path || workspace || undefined;
      if (seed) void fetchDir(seed);
    }
  };

  const handleCreate = async () => {
    if (creating || !workspace.trim()) return;
    setCreating(true);
    setError("");
    try {
      await onCreate(
        botId
          ? { workspace, bot_id: botId }
          : { workspace, provider },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  };

  return (
    <div
      className="phone-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !creating) onClose();
      }}
    >
      <section
        className="phone-new-chat"
        role="dialog"
        aria-modal="true"
        aria-label="New conversation"
      >
        <header className="phone-new-chat-head">
          <div>
            <h2>New conversation</h2>
            <p>Choose a project folder and assistant on your desktop</p>
          </div>
          <button
            type="button"
            className="phone-icon-button"
            aria-label="Close new conversation"
            disabled={creating}
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="phone-new-chat-body">
          <div className="phone-picker-section">
            <div className="phone-picker-label-row">
              <span className="phone-picker-label">Project folder</span>
              <div className="phone-picker-tabs" role="tablist" aria-label="Project source">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "recent"}
                  className={tab === "recent" ? "active" : ""}
                  onClick={() => setTab("recent")}
                >
                  Recent
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "browse"}
                  className={tab === "browse" ? "active" : ""}
                  onClick={handleOpenBrowse}
                >
                  Browse
                </button>
              </div>
            </div>

            <div className="phone-picker-search">
              <Icon name="search" size={15} />
              <input
                type="search"
                aria-label="Filter project folders"
                placeholder={tab === "recent" ? "Filter recent projects…" : "Filter folders here…"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            {tab === "browse" && (
              <>
                {!!data?.roots.length && (
                  <div className="phone-picker-roots">
                    {data.roots.map((root) => (
                      <button
                        type="button"
                        key={root.path}
                        className={data.current_path === root.path ? "active" : ""}
                        onClick={() => { setQuery(""); void fetchDir(root.path); }}
                      >
                        <Icon name="folder" size={13} />
                        <span>{root.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                {data?.current_path && (
                  <div className="phone-picker-crumb">
                    {data.parent_path && (
                      <button
                        type="button"
                        className="phone-crumb-up"
                        aria-label="Parent folder"
                        onClick={() => { setQuery(""); void fetchDir(data.parent_path || undefined); }}
                      >
                        ← Up
                      </button>
                    )}
                    <span title={data.current_path}>{baseName(data.current_path)}</span>
                    <button
                      type="button"
                      className={`phone-crumb-use${workspace === data.current_path ? " active" : ""}`}
                      onClick={() => setWorkspace(data.current_path || "")}
                    >
                      {workspace === data.current_path ? "Selected" : "Use folder"}
                    </button>
                  </div>
                )}
              </>
            )}

            <div className="phone-picker-list" role="listbox" aria-label="Project folders">
              {loading && <p className="phone-picker-empty">Loading project folders…</p>}
              {!loading && tab === "recent" && !filteredRecent.length && (
                <p className="phone-picker-empty">No matching projects. Switch to Browse to pick any folder.</p>
              )}
              {!loading && tab === "recent" && filteredRecent.map((item) => {
                const selected = workspace === item.path;
                return (
                  <button
                    type="button"
                    key={item.path}
                    role="option"
                    aria-selected={selected}
                    className={`phone-project-row${selected ? " selected" : ""}`}
                    onClick={() => setWorkspace(item.path)}
                  >
                    <Icon name={item.is_git ? "branch" : "folder"} size={16} />
                    <span className="phone-project-info">
                      <strong>{item.name}</strong>
                      <small>{item.parent || item.path}</small>
                    </span>
                    {item.active_sessions > 0 ? (
                      <span className="phone-project-badge">{item.active_sessions} open</span>
                    ) : item.is_git ? (
                      <span className="phone-project-badge">Git</span>
                    ) : null}
                    {selected && <Icon name="check" size={16} />}
                  </button>
                );
              })}

              {!loading && tab === "browse" && !filteredFolders.length && (
                <p className="phone-picker-empty">No subfolders here. Tap “Use folder” above to select this directory.</p>
              )}
              {!loading && tab === "browse" && filteredFolders.map((item) => {
                const selected = workspace === item.path;
                return (
                  <div key={item.path} className={`phone-browse-row${selected ? " selected" : ""}`}>
                    <button
                      type="button"
                      className="phone-browse-open"
                      onClick={() => { setQuery(""); void fetchDir(item.path); }}
                    >
                      <Icon name={item.is_git ? "branch" : "folder"} size={16} />
                      <span className="phone-project-info">
                        <strong>{item.name}</strong>
                        <small>{item.is_git ? "Git repository" : "Open folder"}</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`phone-browse-pick${selected ? " active" : ""}`}
                      aria-label={`Select ${item.name}`}
                      onClick={() => setWorkspace(item.path)}
                    >
                      {selected ? <Icon name="check" size={15} /> : "Select"}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="phone-picker-section">
            <span className="phone-picker-label">Assistant</span>
            <div className="phone-assistant-pills" role="radiogroup" aria-label="Choose assistant">
              {enabledBots.map((bot) => {
                const active = botId === bot.id;
                return (
                  <button
                    type="button"
                    key={bot.id}
                    role="radio"
                    aria-checked={active}
                    className={`phone-assistant-pill${active ? " active" : ""}`}
                    onClick={() => { setBotId(bot.id); setProvider(bot.provider); }}
                  >
                    <BotAvatar bot={bot} size={20} />
                    <span>{bot.name}</span>
                  </button>
                );
              })}
              {PROVIDERS.map((p) => {
                const active = !botId && provider === p;
                return (
                  <button
                    type="button"
                    key={p}
                    role="radio"
                    aria-checked={active}
                    className={`phone-assistant-pill${active ? " active" : ""}`}
                    onClick={() => { setBotId(""); setProvider(p); }}
                  >
                    <Icon name="sparkles" size={14} />
                    <span>{providerNames[p]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {error && <div className="phone-error" role="alert">{error}</div>}
        </div>

        <footer className="phone-new-chat-foot">
          <div className="phone-new-chat-summary">
            <strong>{workspace ? baseName(workspace) : "Choose a folder"}</strong>
            <small>{actorLabel}</small>
          </div>
          <button
            type="button"
            className="phone-new-chat-start"
            disabled={creating || !workspace.trim()}
            onClick={() => void handleCreate()}
          >
            {creating ? "Starting…" : "Start chat"}
          </button>
        </footer>
      </section>
    </div>
  );
}
