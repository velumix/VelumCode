import { useCallback, useEffect, useMemo, useState } from "react";
import Icon from "../components/Icon";
import {
  describeFile,
  groupStatus,
  parseStatus,
  type ChangedFile,
  type GitState,
} from "../components/gitStatus";

interface DiffResult {
  diff: string;
  truncated?: boolean;
  untracked?: boolean;
}

interface ActionResult {
  ok: boolean;
  output?: string;
  state?: GitState;
}

interface Props {
  canControl: boolean;
  loadState: () => Promise<GitState>;
  loadDiff: (base: string, path: string) => Promise<DiffResult>;
  runAction: (body: Record<string, unknown>) => Promise<ActionResult>;
  onAttachDiff?: ((diffText: string, branch: string, file?: string) => void) | undefined;
  onClose: () => void;
}

export default function MobileGitModal({
  canControl,
  loadState,
  loadDiff,
  runAction,
  onAttachDiff,
  onClose,
}: Props) {
  const [tab, setTab] = useState<"changes" | "branches" | "history">("changes");
  const [state, setState] = useState<GitState | null>(null);
  const [selectedFile, setSelectedFile] = useState("");
  const [diff, setDiff] = useState("");
  const [diffTruncated, setDiffTruncated] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [newBranch, setNewBranch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const next = await loadState();
      setState(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [loadState]);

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

  const { files } = useMemo(() => parseStatus(state?.status ?? ""), [state?.status]);
  const groups = useMemo(() => groupStatus(files), [files]);

  const inspectFile = async (path: string) => {
    setSelectedFile(path);
    setDiff("");
    setDiffTruncated(false);
    setError("");
    try {
      const res = await loadDiff(state?.current || "HEAD", path);
      setDiff(res.diff || "(No diff output)");
      setDiffTruncated(!!res.truncated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const perform = async (body: Record<string, unknown>, successMsg: string) => {
    if (!canControl || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await runAction(body);
      if (res.state) setState(res.state);
      else await refresh();
      setNotice(res.output ? `${successMsg}: ${res.output.slice(0, 160)}` : successMsg);
      if (selectedFile) {
        try {
          const nextDiff = await loadDiff(res.state?.current || state?.current || "HEAD", selectedFile);
          setDiff(nextDiff.diff || "");
        } catch {
          setDiff("");
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const renderDiffLines = (text: string) => {
    const lines = text.split("\n");
    return (
      <pre className="phone-git-diff-pre">
        {lines.map((line, i) => {
          const cls = line.startsWith("+") && !line.startsWith("+++")
            ? "add"
            : line.startsWith("-") && !line.startsWith("---")
              ? "del"
              : line.startsWith("@@")
                ? "hunk"
                : "";
          return (
            <span key={i} className={`phone-diff-line ${cls}`}>
              {line}
              {"\n"}
            </span>
          );
        })}
      </pre>
    );
  };

  const renderFileRow = (file: ChangedFile, staged: boolean) => (
    <div key={`${staged ? "s" : "u"}:${file.path}`} className={`phone-git-file${selectedFile === file.path ? " active" : ""}`}>
      <button
        type="button"
        className="phone-git-file-main"
        onClick={() => void inspectFile(file.path)}
      >
        <span className="phone-git-flag">{file.x}{file.y}</span>
        <span>
          <strong>{file.path}</strong>
          <small>{describeFile(file)}</small>
        </span>
      </button>
      {canControl && (
        <div className="phone-git-file-btns">
          <button
            type="button"
            disabled={busy}
            aria-label={staged ? `Unstage ${file.path}` : `Stage ${file.path}`}
            onClick={() =>
              void perform(
                { action: staged ? "unstage" : "stage", path: file.path },
                staged ? `Unstaged ${file.path}` : `Staged ${file.path}`,
              )
            }
          >
            {staged ? "−" : "+"}
          </button>
          {!staged && file.x !== "?" && file.y !== "?" && (
            <button
              type="button"
              disabled={busy}
              aria-label={`Discard ${file.path}`}
              title="Discard working-tree changes"
              onClick={() =>
                void perform(
                  { action: "discard", path: file.path },
                  `Discarded changes in ${file.path}`,
                )
              }
            >
              ↺
            </button>
          )}
        </div>
      )}
    </div>
  );

  const stagedCount = groups.staged.length;
  const unstagedList = [...groups.unstaged, ...groups.untracked];

  return (
    <div
      className="phone-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section className="phone-new-chat phone-git-modal" role="dialog" aria-modal="true" aria-label="Git workstation">
        <header className="phone-new-chat-head">
          <div>
            <h2>Git · {state?.current || "Loading…"}</h2>
            <p>
              {state?.upstream
                ? `${state.upstream} · ↑${state.ahead ?? 0} ↓${state.behind ?? 0}`
                : state?.root || "Desktop repository"}
            </p>
          </div>
          <button type="button" className="phone-icon-button" aria-label="Close Git workstation" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="phone-new-chat-body">
          <div className="phone-git-toolbar">
            <div className="phone-picker-tabs" role="tablist" aria-label="Git views">
              <button type="button" role="tab" aria-selected={tab === "changes"} className={tab === "changes" ? "active" : ""} onClick={() => setTab("changes")}>
                Changes ({files.length})
              </button>
              <button type="button" role="tab" aria-selected={tab === "branches"} className={tab === "branches" ? "active" : ""} onClick={() => setTab("branches")}>
                Branches ({state?.branches?.length ?? 0})
              </button>
              <button type="button" role="tab" aria-selected={tab === "history"} className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}>
                Log
              </button>
            </div>

            {canControl && (
              <div className="phone-git-sync-btns">
                <button type="button" className="phone-action-btn" disabled={busy || loading} onClick={() => void perform({ action: "pull" }, "Pulled")}>
                  Pull
                </button>
                <button type="button" className="phone-action-btn" disabled={busy || loading} onClick={() => void perform({ action: "push" }, "Pushed")}>
                  Push
                </button>
                <button type="button" className="phone-action-btn" disabled={loading} aria-label="Refresh Git" onClick={() => void refresh()}>
                  <Icon name="reset" size={13} />
                </button>
              </div>
            )}
          </div>

          {notice && <div className="phone-auth-status" role="status"><p>{notice}</p></div>}
          {error && <div className="phone-error" role="alert">{error}</div>}
          {loading && !state && <p className="phone-picker-empty">Loading repository status…</p>}

          {tab === "changes" && state && (
            <>
              {canControl && files.length > 0 && (
                <div className="phone-provider-actions">
                  <button type="button" className="phone-action-btn" disabled={busy} onClick={() => void perform({ action: "stage_all" }, "Staged all changes")}>
                    Stage all
                  </button>
                  {stagedCount > 0 && (
                    <button type="button" className="phone-action-btn" disabled={busy} onClick={() => void perform({ action: "unstage_all" }, "Unstaged all changes")}>
                      Unstage all
                    </button>
                  )}
                </div>
              )}

              {files.length === 0 ? (
                <p className="phone-picker-empty">Working tree is clean on {state.current || "HEAD"}.</p>
              ) : (
                <div className="phone-git-sections">
                  {stagedCount > 0 && (
                    <div className="phone-git-group">
                      <span className="phone-picker-label">Staged ({stagedCount})</span>
                      {groups.staged.map((f) => renderFileRow(f, true))}
                    </div>
                  )}
                  {unstagedList.length > 0 && (
                    <div className="phone-git-group">
                      <span className="phone-picker-label">Changes ({unstagedList.length})</span>
                      {unstagedList.map((f) => renderFileRow(f, false))}
                    </div>
                  )}
                </div>
              )}

              {selectedFile && (
                <div className="phone-git-diff-box">
                  <div className="phone-git-diff-head">
                    <strong>{selectedFile}</strong>
                    {onAttachDiff && diff && (
                      <button
                        type="button"
                        className="phone-action-btn"
                        onClick={() => {
                          onAttachDiff(diff, state.current || "HEAD", selectedFile);
                          onClose();
                        }}
                      >
                        Attach to chat
                      </button>
                    )}
                  </div>
                  {diffTruncated && <small className="phone-picker-empty">Diff truncated for mobile preview.</small>}
                  {renderDiffLines(diff)}
                </div>
              )}

              {canControl && (
                <form
                  className="phone-git-commit-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!commitMsg.trim()) return;
                    void perform({ action: "commit", message: commitMsg.trim() }, "Committed").then(() => setCommitMsg(""));
                  }}
                >
                  <input
                    type="text"
                    aria-label="Commit message"
                    placeholder={stagedCount > 0 ? `Commit ${stagedCount} staged file(s)…` : "Stage changes, then write commit message…"}
                    value={commitMsg}
                    onChange={(e) => setCommitMsg(e.target.value)}
                    maxLength={2000}
                  />
                  <button type="submit" disabled={busy || !commitMsg.trim() || stagedCount === 0}>
                    Commit
                  </button>
                </form>
              )}
            </>
          )}

          {tab === "branches" && state && (
            <div className="phone-git-branches">
              {canControl && (
                <form
                  className="phone-git-commit-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newBranch.trim()) return;
                    void perform({ action: "checkout", branch: newBranch.trim(), create: true }, `Created ${newBranch.trim()}`).then(() => setNewBranch(""));
                  }}
                >
                  <input
                    type="text"
                    aria-label="New branch name"
                    placeholder="New branch name…"
                    value={newBranch}
                    onChange={(e) => setNewBranch(e.target.value)}
                    maxLength={120}
                  />
                  <button type="submit" disabled={busy || !newBranch.trim()}>
                    Create
                  </button>
                </form>
              )}
              <div className="phone-picker-list">
                {(state.branches ?? []).map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    className={`phone-picker-item${b.name === state.current ? " selected" : ""}`}
                    disabled={!canControl || busy || b.name === state.current}
                    onClick={() => void perform({ action: "checkout", branch: b.name, create: false }, `Switched to ${b.name}`)}
                  >
                    <Icon name="branch" size={16} />
                    <span>
                      <strong>{b.name}</strong>
                      <small>{b.upstream || b.head || "Local branch"}</small>
                    </span>
                    {b.name === state.current && <em className="phone-picker-badge">Active</em>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {tab === "history" && state && (
            <div className="phone-picker-list">
              {(state.log ?? []).length === 0 ? (
                <p className="phone-picker-empty">No recent commits found.</p>
              ) : (
                (state.log ?? []).map((c) => (
                  <div key={c.hash} className="phone-git-commit-row">
                    <code>{c.short}</code>
                    <div>
                      <strong>{c.subject}</strong>
                      <small>{c.author} · {c.date}</small>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
