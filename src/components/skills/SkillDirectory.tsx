import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import Icon from "../Icon";
import type { GitHubRepoResult, InstalledSkill, SkillCatalog } from "../../skills";
import { CATEGORIES, Tags } from "./skillBits";

export default function SkillDirectory({
  skills,
  busy,
  onReview,
  onManage,
  onAdd,
  onNew,
}: {
  skills: InstalledSkill[];
  busy: boolean;
  onReview: (repo: string, id?: string, commit?: string) => void;
  onManage: () => void;
  onAdd: () => void;
  onNew: () => void;
}) {
  const [view, setView] = useState<SkillCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [githubResults, setGithubResults] = useState<GitHubRepoResult[] | null>(null);
  const [searchingGithub, setSearchingGithub] = useState(false);
  const [githubError, setGithubError] = useState("");
  const [searchedTerm, setSearchedTerm] = useState("");
  const flight = useRef(false);
  const alive = useRef(true);

  const runGithubSearch = async (queryToSearch?: string) => {
    const term = (queryToSearch !== undefined ? queryToSearch : search).trim();
    setSearchingGithub(true);
    setGithubError("");
    setSearchedTerm(term);
    try {
      const results = await invoke<GitHubRepoResult[]>("skills_search_github", { query: term });
      if (alive.current) setGithubResults(results);
    } catch (e) {
      if (alive.current) setGithubError(String(e));
    } finally {
      if (alive.current) setSearchingGithub(false);
    }
  };

  const load = async (refresh: boolean) => {
    if (flight.current) return;
    flight.current = true;
    setLoading(true);
    setError("");
    try {
      const next = await invoke<SkillCatalog>("skills_catalog", { refresh });
      if (alive.current) setView(next);
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      flight.current = false;
      if (alive.current) setLoading(false);
    }
  };

  useEffect(() => {
    alive.current = true;
    void load(false);
    void runGithubSearch("");
    return () => {
      alive.current = false;
    };
  }, []);

  // Debounced search on user input
  useEffect(() => {
    const timer = setTimeout(() => {
      void runGithubSearch(search);
    }, 400);
    return () => clearTimeout(timer);
  }, [search]);

  const list =
    view?.catalog.skills.filter((s) =>
      `${s.manifest.name} ${s.manifest.description} ${s.manifest.author} ${s.repository} ${s.manifest.tags.join(" ")}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    ) || [];

  return (
    <section className="plugin-directory" aria-label="Skill directory">
      <div className="plugin-directory-tools">
        <form
          className="plugin-search"
          onSubmit={(e) => {
            e.preventDefault();
            void runGithubSearch();
          }}
        >
          <Icon name="search" size={17} />
          <input
            aria-label="Search skills"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            placeholder="Search skills, or type a topic/keyword…"
            type="search"
          />
          {search.trim().length >= 2 && (
            <button
              type="submit"
              className="plugin-primary"
              disabled={busy || searchingGithub}
              title="Search GitHub live"
              style={{
                minHeight: "28px",
                padding: "0 10px",
                fontSize: "calc(11px * var(--ui-scale, 1))",
                borderRadius: "6px",
                whiteSpace: "nowrap",
              }}
            >
              {searchingGithub ? "Searching…" : "Search"}
            </button>
          )}
        </form>
        <button
          disabled={loading || busy || searchingGithub}
          onClick={() => {
            void load(true);
            void runGithubSearch(search);
          }}
          aria-label="Refresh skill directory"
          title="Refresh directory and GitHub skills"
        >
          <Icon name="reset" size={16} />
        </button>
      </div>

      <div className="skill-category-chips">
        {CATEGORIES.map((cat) => {
          const isSelected =
            cat === "All"
              ? !search
              : search.toLowerCase() === cat.toLowerCase();
          return (
            <button
              key={cat}
              type="button"
              className={`skill-category-chip${isSelected ? " active" : ""}`}
              onClick={() => {
                const val = cat === "All" ? "" : cat;
                setSearch(val);
                void runGithubSearch(val);
              }}
            >
              {cat}
            </button>
          );
        })}
      </div>

      {view?.notice && (
        <p className="plugin-catalog-notice" role="status">
          {view.notice}
        </p>
      )}
      {error && (
        <p className="plugin-error" role="alert">
          {error}
        </p>
      )}
      {githubError && (
        <p className="plugin-error" role="alert">
          {githubError}
        </p>
      )}

      {list.length > 0 && (
        <>
          <div className="plugin-directory-heading">
            <span>
              {loading
                ? "Loading directory…"
                : `Official Directory (${list.length})`}
            </span>
            <span>Reviewed listings · Works with every provider</span>
          </div>
          <div className="plugin-directory-grid" aria-busy={loading}>
            {list.map((s) => {
              const installed = skills.find((i) => i.manifest.id === s.manifest.id);
              const same = installed?.origin?.repository === s.repository;
              const exact = same && installed?.origin?.commit === s.commit;
              return (
                <article className="plugin-listing" key={s.manifest.id}>
                  <div className="plugin-listing-heading">
                    <span className="plugin-listing-icon">
                      <Icon name="sparkles" size={22} />
                    </span>
                    <div>
                      <h3>{s.manifest.name}</h3>
                      <span>By {s.manifest.author}</span>
                    </div>
                    <span className="plugin-listing-version">
                      v{s.manifest.version}
                    </span>
                  </div>
                  <p>{s.manifest.description}</p>
                  <Tags tags={s.manifest.tags} />
                  <span className="plugin-listing-meta">
                    Instructions only · No code runs
                  </span>
                  <div className="plugin-listing-actions">
                    <button
                      className={exact ? "" : "plugin-primary"}
                      disabled={busy || loading}
                      onClick={() =>
                        exact
                          ? onManage()
                          : onReview(s.repository, s.manifest.id, s.commit)
                      }
                    >
                      {exact
                        ? "Installed"
                        : installed
                          ? "Review listed version"
                          : "Review & install"}
                    </button>
                    <button
                      className="plugin-source-link"
                      onClick={() =>
                        void openUrl(
                          `https://github.com/${s.repository}/tree/${s.commit}`,
                        ).catch((e) => setError(String(e)))
                      }
                    >
                      View on GitHub ↗
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {githubResults && githubResults.length > 0 && (
        <>
          <div className="plugin-directory-heading" style={{ marginTop: list.length ? "24px" : "12px" }}>
            <span>
              {searchedTerm
                ? `GitHub Skills for "${searchedTerm}" (${githubResults.length})`
                : `Featured & Trending GitHub Skills (${githubResults.length})`}
            </span>
            <span>{searchingGithub ? "Searching GitHub…" : "Public repositories · Click to inspect instructions"}</span>
          </div>
          <div className="plugin-directory-grid" aria-busy={searchingGithub}>
            {githubResults.map((repo) => {
              const installed = skills.find((i) => i.origin?.repository?.toLowerCase() === repo.repository.toLowerCase());
              return (
                <article className="plugin-listing" key={repo.repository}>
                  <div className="plugin-listing-heading">
                    <span className="plugin-listing-icon">
                      <Icon name="sparkles" size={22} />
                    </span>
                    <div>
                      <h3>{repo.repository}</h3>
                      <span>{repo.stars > 0 ? `⭐ ${repo.stars.toLocaleString()} · ` : ""}Public repository</span>
                    </div>
                  </div>
                  <p>{repo.description || "No description provided."}</p>
                  <Tags tags={repo.topics.slice(0, 5)} />
                  <span className="plugin-listing-meta">
                    Live from GitHub · Instruction pack
                  </span>
                  <div className="plugin-listing-actions">
                    <button
                      className="plugin-primary"
                      disabled={busy}
                      onClick={() => onReview(repo.repository)}
                    >
                      {installed ? "Review installed" : "Review & install"}
                    </button>
                    <button
                      className="plugin-source-link"
                      onClick={() =>
                        void openUrl(`https://github.com/${repo.repository}`).catch((e) =>
                          setError(String(e)),
                        )
                      }
                    >
                      View on GitHub ↗
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {githubResults && !githubResults.length && !list.length && !searchingGithub && (
        <div className="plugin-empty">
          <Icon name="search" size={27} />
          <strong>No skills found matching &ldquo;{searchedTerm}&rdquo;</strong>
          <p>Try searching for a different keyword, paste a repository directly in Install from GitHub, or write your own.</p>
          <button className="plugin-primary" onClick={onNew} disabled={busy}>
            Write a skill
          </button>
        </div>
      )}

      {!loading && !list.length && !githubResults && !searchingGithub && (
        <div className="plugin-empty">
          <Icon name="search" size={27} />
          <strong>
            {search ? "No matching skills" : "Discovering skills from GitHub…"}
          </strong>
          <p>
            {search
              ? "Search across all public GitHub repositories live, or try a different term."
              : "Connecting to GitHub to load community skills..."}
          </p>
          <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
            <button
              className="plugin-primary"
              onClick={() => void runGithubSearch()}
              disabled={busy || searchingGithub}
            >
              {searchingGithub ? "Searching GitHub…" : "Search GitHub"}
            </button>
            <button onClick={onNew} disabled={busy}>
              Write a skill
            </button>
          </div>
        </div>
      )}

      <div className="plugin-directory-note">
        <span>Already have a repository link or want to create your own?</span>
        <div style={{ display: "flex", gap: "8px" }}>
          <button onClick={onAdd} disabled={busy}>
            Install from GitHub
          </button>
          <button onClick={onNew} disabled={busy}>
            Write a skill
          </button>
        </div>
      </div>
    </section>
  );
}
