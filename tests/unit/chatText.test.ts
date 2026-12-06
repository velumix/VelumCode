import { test } from "node:test";
import assert from "node:assert/strict";
import {
  asString,
  boundedOutput,
  capped,
  editDiff,
  formatBytes,
  isPlainAllow,
  normalizeWorkspaceFile,
  parseAttachedImage,
  parseJsonSafe,
  preview,
} from "../../src/components/chatText.ts";

test("isPlainAllow accepts automatic and explicit allow decisions", () => {
  assert.equal(isPlainAllow("not_applicable"), true);
  assert.equal(isPlainAllow("allow:session"), true);
  assert.equal(isPlainAllow("deny"), false);
  assert.equal(isPlainAllow("ask"), false);
});

test("preview keeps short text whole and folds long text", () => {
  assert.deepEqual(preview("a\nb\nc"), { head: "a\nb\nc", rest: 0 });
  const long = Array.from({ length: 8 }, (_, i) => `line ${i}`).join("\n");
  const result = preview(long);
  assert.equal(result.head.split("\n").length, 6);
  assert.equal(result.rest, 2);
});

test("capped and boundedOutput cut oversized text with a marker", () => {
  const huge = "x".repeat(4500);
  const cut = capped(huge);
  assert.ok(cut.endsWith("…[500 more chars]"));
  assert.ok(cut.startsWith("x".repeat(4000)));
  const veryHuge = "y".repeat(13_000);
  assert.ok(boundedOutput(veryHuge).endsWith("…[truncated]"));
  assert.equal(boundedOutput("short"), "short");
});

test("asString returns only string values", () => {
  assert.equal(asString("ok"), "ok");
  assert.equal(asString(3), undefined);
  assert.equal(asString(null), undefined);
});

test("parseAttachedImage splits the image tag and swarm roster from the prompt", () => {
  const parsed = parseAttachedImage(
    '<velum-swarm-roster targets="a,b"></velum-swarm-roster>[Attached image: shot.png (file:///C:/ws/shot.png)] describe this',
  );
  assert.equal(parsed.swarmTargets, "a,b");
  assert.equal(parsed.relativePath, "shot.png");
  assert.equal(parsed.imagePath, "file:///C:/ws/shot.png");
  assert.equal(parsed.cleanText, "describe this");
});

test("parseAttachedImage falls back to the original text when nothing matches", () => {
  const parsed = parseAttachedImage("plain prompt");
  assert.equal(parsed.cleanText, "plain prompt");
  assert.equal(parsed.imageTag, undefined);
});

test("formatBytes selects units", () => {
  assert.equal(formatBytes(500), "500 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(2 * 1024 * 1024), "2.0 MB");
});

test("editDiff renders edit and write diffs and rejects unknown tools", () => {
  const edit = editDiff("Edit", { old_string: "a\nb", new_string: "a\nc" });
  assert.equal(edit, "@@ -1,2 +1,2 @@\n-a\n-b\n+a\n+c");
  const write = editDiff("Write", { content: "one\ntwo" });
  assert.ok(write?.startsWith("@@ -0,0 +1,2 @@"));
  assert.equal(editDiff("Read", { file_path: "x" }), null);
});

test("normalizeWorkspaceFile makes workspace paths relative and slashed", () => {
  assert.equal(normalizeWorkspaceFile("C:\\ws\\src\\a.ts", "C:\\ws"), "src/a.ts");
  assert.equal(normalizeWorkspaceFile("file:///C:/ws/src/b.ts", "C:/ws"), "src/b.ts");
  assert.equal(normalizeWorkspaceFile("C:\\other\\c.ts", "C:\\ws"), "C:/other/c.ts");
});

test("parseJsonSafe parses objects and recovers a trailing JSON block", () => {
  assert.deepEqual(parseJsonSafe('{"a":1}'), { a: 1 });
  assert.equal(parseJsonSafe("[1,2]"), null);
  assert.deepEqual(parseJsonSafe('noise\n{"b":2}'), { b: 2 });
  assert.equal(parseJsonSafe(""), null);
});
