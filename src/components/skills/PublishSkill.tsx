import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { SkillPreview } from "../../skills";
import { skillSubmissionUrl } from "../../skills";
import { Tags } from "./skillBits";

export default function PublishSkill() {
  const [repository, setRepository] = useState("");
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState(false);
  const nextButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (preview) {
      nextButton.current?.scrollIntoView({ block: "nearest" });
      nextButton.current?.focus();
    }
  }, [preview]);
  const check = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    setPreview(null);
    setOpened(false);
    try {
      const cleanRepo = repository
        .trim()
        .replace(/^https?:\/\/github\.com\//i, "")
        .replace(/\/(?:tree|blob)\/.*$/i, "")
        .replace(/\.git$/i, "");
      setPreview(
        await invoke<SkillPreview>("skills_preview", {
          repository: cleanRepo,
        }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="plugin-publish" aria-label="Publish your skill">
      <span className="plugin-eyebrow">Made something useful?</span>
      <h3>Share it with everyone.</h3>
      <p>
        Your skill stays in your own GitHub repository as a SKILL.md file.
        Submit it once, and people can find and install it right here.
      </p>
      {!preview && (
        <ol className="plugin-publish-steps">
          <li>
            <strong>Check your repository</strong>
            <span>We read its SKILL.md and skill details.</span>
          </li>
          <li>
            <strong>Submit on GitHub</strong>
            <span>Sign in and send the prefilled submission.</span>
          </li>
          <li>
            <strong>Appear in the directory</strong>
            <span>A maintainer reviews the instructions before they go live.</span>
          </li>
        </ol>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <input
          aria-label="Your skill repository"
          placeholder="https://github.com/you/your-skill"
          value={repository}
          disabled={busy}
          onChange={(e) => {
            setRepository(e.target.value);
            setPreview(null);
            setOpened(false);
          }}
        />
        <button
          className="plugin-primary"
          disabled={busy || !repository.trim()}
        >
          {busy ? "Checking…" : "Check repository"}
        </button>
      </form>
      {error && (
        <p className="plugin-error" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <div className="plugin-review">
          <div className="plugin-card-heading">
            <strong>{preview.manifest.name}</strong>
            <span>v{preview.manifest.version}</span>
          </div>
          <p>{preview.manifest.description}</p>
          <p>
            {preview.origin.repository} · {preview.origin.commit.slice(0, 7)}
          </p>
          <Tags tags={preview.manifest.tags} />
          <p>Repository checks passed · {Math.ceil(preview.bytes / 1024)} KB of instructions</p>
          <button
            ref={nextButton}
            className="plugin-primary"
            onClick={() => {
              void openUrl(skillSubmissionUrl(preview))
                .then(() => setOpened(true))
                .catch((e) => setError(String(e)));
            }}
          >
            Continue on GitHub ↗
          </button>
          <p className="plugin-publish-hint">
            GitHub opens with your repository and version filled in. Review the
            form and choose Submit new issue. Nothing is posted until you submit
            it there.
          </p>
        </div>
      )}
      {opened && (
        <p role="status" className="plugin-catalog-notice">
          Submission opened on GitHub. After you submit it, you can follow its
          review there.
        </p>
      )}
      <div className="plugin-directory-note">
        <button
          onClick={() =>
            void openUrl(
              "https://github.com/velumix/velum-code-skills/issues",
            ).catch((e) => setError(String(e)))
          }
        >
          View submissions ↗
        </button>
        <button
          onClick={() =>
            void openUrl(
              "https://github.com/velumix/VelumCode/blob/main/docs/skills.md",
            ).catch((e) => setError(String(e)))
          }
        >
          Create your first skill ↗
        </button>
      </div>
    </section>
  );
}

