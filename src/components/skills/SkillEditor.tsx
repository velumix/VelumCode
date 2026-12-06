import { useState } from "react";
import type { LocalSkillDraft } from "../../skills";

export default function SkillEditor({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: LocalSkillDraft;
  busy: boolean;
  onSave: (draft: LocalSkillDraft) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [tagsText, setTagsText] = useState(initial.tags.join(", "));
  const [body, setBody] = useState(initial.body);
  const bytes = new TextEncoder().encode(body).length;
  const save = () => {
    const tags = Array.from(
      new Set(
        tagsText
          .toLowerCase()
          .split(/[,\s]+/)
          .map((t) => t.replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, ""))
          .filter(Boolean),
      ),
    ).slice(0, 8);
    onSave({
      id: initial.id ?? null,
      name: name.trim(),
      description: description.trim(),
      tags,
      body,
    });
  };
  return (
    <section className="skill-editor" aria-label={initial.id ? "Edit skill" : "New skill"}>
      <h3>{initial.id ? "Edit skill" : "New skill"}</h3>
      <p>
        Skills are plain Markdown instructions. When you enable a skill for a
        conversation, its text is sent to your chosen provider with each turn.
        Say when the skill applies, then how to work.
      </p>
      {initial.id && (
        <p className="skill-editor-id">
          ID <code>{initial.id}</code>
        </p>
      )}
      <label className="skill-field">
        Name
        <input
          aria-label="Skill name"
          value={name}
          disabled={busy}
          maxLength={80}
          placeholder="Release notes writer"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="skill-field">
        Description <span>(shown in Browse and the picker)</span>
        <input
          aria-label="Skill description"
          value={description}
          disabled={busy}
          maxLength={500}
          placeholder="Draft release notes from merged changes, grouped by user impact."
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <label className="skill-field">
        Tags <span>(comma separated, up to 8)</span>
        <input
          aria-label="Skill tags"
          value={tagsText}
          disabled={busy}
          placeholder="writing, release"
          onChange={(e) => setTagsText(e.target.value)}
        />
      </label>
      <label className="skill-field">
        Instructions
        <textarea
          className="skill-body-editor"
          aria-label="Skill instructions"
          value={body}
          disabled={busy}
          placeholder={
            "# Release notes writer\n\nUse this skill when the user asks for release notes.\n\n## Method\n1. Read the merged changes since the last tag.\n2. Group by user impact, not by file.\n3. Keep each entry to one line."
          }
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <div className="plugin-actions">
        <button
          className="plugin-primary"
          disabled={busy || !name.trim() || !description.trim() || !body.trim() || bytes > 32 * 1024}
          onClick={save}
        >
          {busy ? "Saving…" : initial.id ? "Save changes" : "Create skill"}
        </button>
        <button disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <small>
          {(bytes / 1024).toFixed(1)} KB / 32 KB
        </small>
      </div>
    </section>
  );
}

