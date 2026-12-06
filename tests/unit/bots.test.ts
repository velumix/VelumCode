import { test } from "node:test";
import assert from "node:assert/strict";
import { assignmentFor, botPresets, duplicateBot, localTimezone, newBot } from "../../src/bots.ts";

const options = { model: "muse-deep", reasoning: "high" };

test("newBot starts enabled with sane automation defaults", () => {
  const bot = newBot("muse", options);
  assert.match(bot.id, /^[0-9a-f-]{36}$/);
  assert.equal(bot.enabled, true);
  assert.equal(bot.provider, "muse");
  assert.deepEqual(bot.options, options);
  assert.notEqual(bot.options, options, "options are copied, not aliased");
  assert.equal(bot.memory_budget, 3000);
  assert.equal(bot.automatic, true);
  assert.equal(bot.allow_handoffs, true);
  assert.deepEqual(bot.skill_ids, []);
  assert.ok(bot.timezone.length > 0);
});

test("assignmentFor mirrors the bot's schedule settings", () => {
  const bot = newBot("codex", options);
  bot.default_cron = "0 9 * * 1-5";
  bot.timezone = "Europe/Paris";
  bot.automatic = false;
  assert.deepEqual(assignmentFor(bot), {
    bot_id: bot.id,
    cron: "0 9 * * 1-5",
    timezone: "Europe/Paris",
    automatic: false,
  });
});

test("duplicateBot copies content under a new id and disables automation", () => {
  const bot = newBot("claude", options);
  bot.name = "Neon";
  bot.skill_ids = ["a", "b"];
  const copy = duplicateBot(bot);
  assert.notEqual(copy.id, bot.id);
  assert.equal(copy.name, "Neon copy");
  assert.equal(copy.automatic, false);
  assert.equal(copy.revision, "");
  assert.deepEqual(copy.skill_ids, ["a", "b"]);
  assert.notEqual(copy.skill_ids, bot.skill_ids);
  assert.notEqual(copy.options, bot.options);
});

test("duplicateBot keeps names within the byte budget", () => {
  const bot = newBot("muse", options);
  bot.name = "é".repeat(60);
  const copy = duplicateBot(bot);
  assert.ok(new TextEncoder().encode(copy.name).length <= 75 + " copy".length);
  assert.ok(copy.name.endsWith(" copy"));
});

test("botPresets are unique and fully described", () => {
  assert.equal(new Set(botPresets.map((preset) => preset.id)).size, botPresets.length);
  for (const preset of botPresets) {
    assert.ok(preset.name);
    assert.ok(preset.soul.includes("{{name}}"));
    assert.ok(preset.agent.length > 40);
  }
});

test("localTimezone falls back to a non-empty zone", () => {
  assert.ok(localTimezone().length > 0);
});
