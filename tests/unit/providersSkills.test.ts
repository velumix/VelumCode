import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOptions, type ModelCatalog } from "../../src/providers.ts";
import { skillSubmissionUrl, type SkillPreview } from "../../src/skills.ts";

const catalog: ModelCatalog = {
  models: [
    { id: "m1", label: "M1", description: "", efforts: ["low", "high"], default_effort: "high" },
    { id: "m2", label: "M2", description: "", efforts: [], default_effort: "" },
  ],
  notice: null,
  defaults: { model: "m2", reasoning: "low" },
};

test("resolveOptions keeps an explicit model and valid effort", () => {
  assert.deepEqual(resolveOptions({ model: "m1", reasoning: "low" }, catalog), { model: "m1", reasoning: "low" });
});

test("resolveOptions falls back to the catalog default model", () => {
  assert.deepEqual(resolveOptions({ model: "", reasoning: "" }, catalog), { model: "m2", reasoning: "" });
});

test("resolveOptions replaces an unsupported effort with the model default", () => {
  assert.deepEqual(resolveOptions({ model: "m1", reasoning: "bogus" }, catalog), { model: "m1", reasoning: "high" });
});

test("resolveOptions keeps an unknown model id untouched", () => {
  assert.deepEqual(resolveOptions({ model: "ghost", reasoning: "x" }, catalog), { model: "ghost", reasoning: "x" });
});

test("resolveOptions tolerates an empty catalog", () => {
  assert.deepEqual(resolveOptions({ model: "", reasoning: "" }, { models: [], notice: null }), { model: "", reasoning: "" });
});

test("skillSubmissionUrl encodes the skill origin into the issue link", () => {
  const preview = { origin: { repository: "velumix/demo-skill", commit: "abc123" } } as SkillPreview;
  const url = new URL(skillSubmissionUrl(preview));
  assert.equal(url.origin + url.pathname, "https://github.com/velumix/velum-code-skills/issues/new");
  assert.equal(url.searchParams.get("template"), "skill.yml");
  assert.equal(url.searchParams.get("title"), "Skill: velumix/demo-skill");
  assert.equal(url.searchParams.get("repository"), "velumix/demo-skill");
  assert.equal(url.searchParams.get("commit"), "abc123");
});
