import { test } from "node:test";
import assert from "node:assert/strict";
import { alpha, contrast, mix } from "../../src/appearance.ts";

test("mix interpolates between two hex colors", () => {
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
});

test("mix returns the endpoints unchanged", () => {
  assert.equal(mix("#ff0000", "#0000ff", 0), "#ff0000");
  assert.equal(mix("#ff0000", "#0000ff", 1), "#0000ff");
});

test("alpha renders rgba and clamps the opacity", () => {
  assert.equal(alpha("#ff0000", 0.5), "rgba(255, 0, 0, 0.5)");
  assert.equal(alpha("#000000", 2), "rgba(0, 0, 0, 1)");
  assert.equal(alpha("#000000", -1), "rgba(0, 0, 0, 0)");
});

test("contrast spans 1 for identical colors and 21 for black on white", () => {
  assert.equal(contrast("#000000", "#000000"), 1);
  assert.equal(contrast("#000000", "#ffffff"), 21);
});

test("contrast is symmetric", () => {
  assert.equal(contrast("#123456", "#fedcba"), contrast("#fedcba", "#123456"));
});
