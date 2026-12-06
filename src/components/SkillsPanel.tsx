import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import Icon from "./Icon";
import "./PluginPanel.css";
import "./PluginDirectory.css";
import "./SkillsPanel.css";
import {
  type InstalledSkill,
  type LocalSkillDraft,
  type SkillContent,
  type SkillPreview,
} from "../skills";

import SkillDirectory from "./skills/SkillDirectory";
import { Tags } from "./skills/skillBits";

import PublishSkill from "./skills/PublishSkill";
import SkillEditor from "./skills/SkillEditor";
export default function SkillsPanel({
  skills,
  activeSkillIds,
  onToggleSkill,
  onRefresh,
  onClose,
}: {
  skills: InstalledSkill[];
  activeSkillIds: string[];
  onToggleSkill?: (id: string, on: boolean) => void;
  onRefresh: () => Promise<void>;
  onClose: () => void;
}) {
  const [repository, setRepository] = useState("");
  const [view, setView] = useState<"browse" | "installed" | "add" | "publish" | "edit">("browse");
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<string | null>(null);
  const [viewing, setViewing] = useState<SkillContent | null>(null);
  const [editDraft, setEditDraft] = useState<LocalSkillDraft | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    return () => {
      previous?.focus();
    };
  }, []);
  useEffect(() => {
    const body = panel.current?.querySelector(".plugin-body");
    if (body) body.scrollTop = 0;
  }, [view, viewing]);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const review = (repo: string, expectedId?: string, commit?: string) =>
    void run(async () => {
      setNotice("");
      setPreview(null);
      setViewing(null);
      setView("add");
      const cleanRepo = repo
        .trim()
        .replace(/^https?:\/\/github\.com\//i, "")
        .replace(/\/(?:tree|blob)\/.*$/i, "")
        .replace(/\.git$/i, "");
      const next = await invoke<SkillPreview>("skills_preview", {
        repository: cleanRepo,
        ...(commit ? { commit } : {}),
      });
      if (expectedId && next.manifest.id !== expectedId)
        throw new Error(
          "This repository changed its skill ID. Review it as a new installation.",
        );
      const current = skills.find((s) => s.manifest.id === next.manifest.id);
      if (
        current?.origin?.commit === next.origin.commit &&
        current.digest === next.digest
      ) {
        setNotice(`${next.manifest.name} is up to date.`);
        return;
      }
      setRepository(next.origin.repository);
      setPreview(next);
      requestAnimationFrame(() =>
        panel.current
          ?.querySelector(".plugin-install")
          ?.scrollIntoView({ block: "start" }),
      );
    });
  const openEditor = (skill?: InstalledSkill) =>
    void run(async () => {
      setNotice("");
      setViewing(null);
      if (skill) {
        const content = await invoke<SkillContent>("skills_content", {
          id: skill.manifest.id,
        });
        setEditDraft({
          id: skill.manifest.id,
          name: skill.manifest.name,
          description: skill.manifest.description,
          tags: skill.manifest.tags,
          body: content.body,
        });
      } else {
        setEditDraft({ id: null, name: "", description: "", tags: [], body: "" });
      }
      setView("edit");
    });
  const viewingSkill = viewing
    ? skills.find((s) => s.manifest.id === viewing.manifest.id)
    : undefined;
  const goView = (next: typeof view) => {
    setView(next);
    setViewing(null);
    setError("");
    setNotice("");
    setPreview(null);
  };
  return (
    <div
      className="plugin-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="plugin-panel"
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="skills-title"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
          if (e.key !== "Tab") return;
          const nodes = Array.from(
            panel.current?.querySelectorAll<HTMLElement>(
              "button:not(:disabled), input, textarea, a[href]",
            ) || [],
          ).filter((el) => el.offsetParent !== null);
          const first = nodes[0],
            last = nodes[nodes.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          }
          if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="plugin-header">
          <div>
            <span className="plugin-eyebrow">Teach it your way</span>
            <h2 id="skills-title">Skills</h2>
          </div>
          <button
            className="plugin-close"
            aria-label="Close skills"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <p className="plugin-intro">
          Instruction packs your agent follows when they fit the task. Pick
          skills per conversation from the composer; they work with Muse,
          Codex and Antigravity.
        </p>
        {!viewing && view !== "edit" && (
          <nav className="plugin-navigation" aria-label="Skill sections">
            <div>
              {(
                [
                  ["browse", "Browse"],
                  ["installed", `Installed (${skills.length})`],
                ] as const
              ).map(([id, title]) => (
                <button
                  key={id}
                  aria-current={view === id ? "page" : undefined}
                  disabled={busy}
                  onClick={() => goView(id)}
                >
                  {title}
                </button>
              ))}
            </div>
            <div className="skill-nav-actions">
              <button disabled={busy} onClick={() => openEditor()}>
                New skill
              </button>
              <button
                className="plugin-primary"
                disabled={busy}
                aria-current={view === "publish" ? "page" : undefined}
                onClick={() => goView("publish")}
              >
                Publish your skill
              </button>
            </div>
          </nav>
        )}
        {error && (
          <p className="plugin-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="plugin-notice" role="status">
            {notice}
          </p>
        )}
        <div className="plugin-body">
          {viewing ? (
            <>
              <button className="plugin-back" onClick={() => setViewing(null)}>
                ← All skills
              </button>
              <section className="plugin-run" aria-label="Skill instructions">
                <span className="plugin-eyebrow">
                  {viewingSkill?.origin ? viewingSkill.origin.repository : "Local skill"}
                </span>
                <h3>{viewing.manifest.name}</h3>
                <p>{viewing.manifest.description}</p>
                <Tags tags={viewing.manifest.tags} />
                <p>
                  By {viewing.manifest.author} · v{viewing.manifest.version} ·{" "}
                  {Math.ceil(new TextEncoder().encode(viewing.body).length / 1024)} KB
                </p>
                <div className="plugin-result">
                  <pre className="skill-body">{viewing.body}</pre>
                </div>
                <div className="plugin-actions">
                  {viewingSkill && onToggleSkill && (
                    <button
                      className="plugin-primary"
                      disabled={busy || !viewingSkill.enabled}
                      aria-pressed={activeSkillIds.includes(viewing.manifest.id)}
                      onClick={() =>
                        onToggleSkill(
                          viewing.manifest.id,
                          !activeSkillIds.includes(viewing.manifest.id),
                        )
                      }
                    >
                      {activeSkillIds.includes(viewing.manifest.id)
                        ? "On in this conversation ✓"
                        : "Use in this conversation"}
                    </button>
                  )}
                  {viewingSkill && !viewingSkill.origin && (
                    <button disabled={busy} onClick={() => openEditor(viewingSkill)}>
                      Edit
                    </button>
                  )}
                  {viewingSkill && !viewingSkill.enabled && (
                    <small>Enable this skill in Installed to use it.</small>
                  )}
                </div>
              </section>
            </>
          ) : view === "edit" && editDraft ? (
            <SkillEditor
              key={editDraft.id || "new"}
              initial={editDraft}
              busy={busy}
              onCancel={() => goView("installed")}
              onSave={(draft) =>
                void run(async () => {
                  const saved = await invoke<InstalledSkill>("skills_save_local", {
                    draft,
                  });
                  await onRefresh();
                  setEditDraft(null);
                  setView("installed");
                  setNotice(`${saved.manifest.name} saved. Enable it for a conversation from the composer.`);
                })
              }
            />
          ) : (
            <>
              {view === "browse" && (
                <SkillDirectory
                  skills={skills}
                  busy={busy}
                  onReview={review}
                  onManage={() => goView("installed")}
                  onAdd={() => goView("add")}
                  onNew={() => openEditor()}
                />
              )}
              {view === "publish" && <PublishSkill />}
              {view === "add" && (
                <section className="plugin-install" aria-label="Install a skill">
                  <h3>Install from GitHub</h3>
                  <p>
                    Every skill is a repository with a SKILL.md file. Paste its
                    public GitHub URL to read the full instructions before
                    installing.
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      review(repository.trim());
                    }}
                  >
                    <input
                      aria-label="GitHub repository"
                      placeholder="owner/repository or GitHub URL"
                      value={repository}
                      onChange={(e) => {
                        setRepository(e.target.value);
                        setPreview(null);
                        setNotice("");
                      }}
                      disabled={busy}
                    />
                    <button disabled={busy || !repository.trim()}>
                      {busy ? "Please wait…" : "Review skill"}
                    </button>
                  </form>
                  {preview && (
                    <div className="plugin-review">
                      <div className="plugin-card-heading">
                        <strong>{preview.manifest.name}</strong>
                        <span>
                          v{preview.manifest.version} ·{" "}
                          {Math.ceil(preview.bytes / 1024)} KB
                        </span>
                      </div>
                      <p>{preview.manifest.description}</p>
                      <p>By {preview.manifest.author} · Publisher not verified</p>
                      <Tags tags={preview.manifest.tags} />
                      <p className="plugin-origin">
                        {preview.origin.repository} · Commit{" "}
                        {preview.origin.commit.slice(0, 7)}{" "}
                        <button
                          disabled={busy}
                          onClick={() =>
                            void openUrl(
                              `https://github.com/${preview.origin.repository}/tree/${preview.origin.commit}`,
                            ).catch((e) => setError(String(e)))
                          }
                        >
                          View source ↗
                        </button>
                      </p>
                      {skills.some((s) => s.manifest.id === preview.manifest.id) && (
                        <p>
                          Update from v
                          {
                            skills.find((s) => s.manifest.id === preview.manifest.id)
                              ?.manifest.version
                          }
                          . Its enabled state is kept.
                        </p>
                      )}
                      <h4>Instructions sent to your provider when enabled</h4>
                      <p>
                        Read these in full. They become part of your agent's
                        instructions on turns where this skill is on. They grant
                        no tool permissions beyond the current policy.
                      </p>
                      <div className="plugin-result">
                        <pre className="skill-body">{preview.body}</pre>
                      </div>
                      <div className="plugin-actions">
                        <button
                          className="plugin-primary"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await invoke("skills_install", {
                                repository: preview.origin.repository,
                                reviewedDigest: preview.digest,
                              });
                              setPreview(null);
                              setRepository("");
                              await onRefresh();
                              setView("installed");
                              setNotice(`${preview.manifest.name} installed. Turn it on for a conversation from the composer.`);
                            })
                          }
                        >
                          Install skill
                          {skills.some((s) => s.manifest.id === preview.manifest.id)
                            ? " update"
                            : ""}
                        </button>
                        <button disabled={busy} onClick={() => setPreview(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )}
              {view === "installed" && (
                <section aria-label="Installed skills">
                  <div className="plugin-section-title">
                    <h3>Installed</h3>
                    <span>{skills.length} / 64</span>
                  </div>
                  {!skills.length && (
                    <div className="plugin-empty">
                      <Icon name="sparkles" size={28} />
                      <strong>Teach it once, reuse it everywhere.</strong>
                      <p>
                        Install a skill from Browse or GitHub, or write your
                        own. Then turn it on per conversation from the composer.
                      </p>
                      <button className="plugin-primary" onClick={() => openEditor()} disabled={busy}>
                        New skill
                      </button>
                    </div>
                  )}
                  {skills.map((s) => (
                    <article className="plugin-card" key={s.manifest.id}>
                      <div className="plugin-card-heading">
                        <strong>{s.manifest.name}</strong>
                        <span>v{s.manifest.version}</span>
                        {activeSkillIds.includes(s.manifest.id) && (
                          <span className="skill-active-chip">On in this chat</span>
                        )}
                        <button
                          disabled={busy}
                          role="switch"
                          aria-checked={s.enabled}
                          aria-label={`Enable ${s.manifest.name}`}
                          onClick={() =>
                            void run(async () => {
                              await invoke("skills_enable", {
                                id: s.manifest.id,
                                enabled: !s.enabled,
                              });
                              await onRefresh();
                            })
                          }
                        >
                          {s.enabled ? "Enabled" : "Disabled"}
                        </button>
                      </div>
                      <p>{s.manifest.description}</p>
                      <Tags tags={s.manifest.tags} />
                      <small>By {s.manifest.author}</small>
                      {s.origin ? (
                        <div className="plugin-origin">
                          <button
                            onClick={() =>
                              void openUrl(
                                `https://github.com/${s.origin!.repository}/tree/${s.origin!.commit}`,
                              ).catch((e) => setError(String(e)))
                            }
                          >
                            {s.origin.repository} ↗
                          </button>
                          <span>{s.origin.commit.slice(0, 7)}</span>
                          <button
                            disabled={busy}
                            onClick={() => review(s.origin!.repository, s.manifest.id)}
                          >
                            Check for updates
                          </button>
                        </div>
                      ) : (
                        <p>Local skill · Stored only on this computer</p>
                      )}
                      <div className="plugin-commands">
                        <button
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              setViewing(
                                await invoke<SkillContent>("skills_content", {
                                  id: s.manifest.id,
                                }),
                              );
                            })
                          }
                        >
                          View instructions<span>↗</span>
                        </button>
                        {!s.origin && (
                          <button disabled={busy} onClick={() => openEditor(s)}>
                            Edit<span>↗</span>
                          </button>
                        )}
                        {onToggleSkill && (
                          <button
                            disabled={busy || !s.enabled}
                            aria-pressed={activeSkillIds.includes(s.manifest.id)}
                            onClick={() =>
                              onToggleSkill(
                                s.manifest.id,
                                !activeSkillIds.includes(s.manifest.id),
                              )
                            }
                          >
                            {activeSkillIds.includes(s.manifest.id)
                              ? "On in this chat ✓"
                              : "Use in this chat"}
                          </button>
                        )}
                      </div>
                      <button
                        className="plugin-remove"
                        disabled={busy}
                        onClick={() => setRemove(s.manifest.id)}
                      >
                        Remove
                      </button>
                      {remove === s.manifest.id && (
                        <div className="plugin-remove-confirm">
                          <span>Remove this skill from this computer?</span>
                          <button
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await invoke("skills_remove", { id: s.manifest.id });
                                setRemove(null);
                                await onRefresh();
                              })
                            }
                          >
                            Remove skill
                          </button>
                          <button onClick={() => setRemove(null)}>Keep</button>
                        </div>
                      )}
                    </article>
                  ))}
                </section>
              )}
            </>
          )}
        </div>
        <div className="plugin-footer">
          <span>Write your own</span>
          <button
            onClick={() =>
              void openUrl(
                "https://github.com/velumix/VelumCode/blob/main/docs/skills.md",
              ).catch((e) => setError(String(e)))
            }
          >
            Skill guide & example ↗
          </button>
        </div>
      </div>
    </div>
  );
}
