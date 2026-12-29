import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, truncate, width, wrap } from "../../cli/tui/text.js";

test("clean removes escape sequences, control characters and direction overrides", () => {
  assert.equal(clean("a\x1b[31mb\x1b]0;title\x07c\x07\u202ed\ne"), "abcd e");
});

test("wide characters count as two columns", () => {
  assert.equal(width("a界🙂"), 5);
  assert.equal(truncate("界界界", 5), "界界…");
});

test("wrap breaks long words and ends a cut-off text with an ellipsis", () => {
  assert.deepEqual(wrap("abcdef gh", 4), ["abcd", "ef", "gh"]);
  assert.deepEqual(wrap("one two three", 5, 2), ["one", "two…"]);
});
