import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownLines } from "../../cli/tui/markdown.js";
import { width } from "../../cli/tui/text.js";
import { plain } from "../support/tui.js";

const drawn = (markdown, columns = 80, options) => markdownLines(markdown, columns, options);
const shown = (markdown, columns, options) => plain(drawn(markdown, columns, options));

test("inline code, bold text and links are styled and their marks hidden", () => {
  assert.deepEqual(drawn("a `b` **c** __d e__ [f](g)"), [
    "a \x1b[36mb\x1b[0m \x1b[1mc\x1b[0m \x1b[1md e\x1b[0m \x1b[4mf\x1b[0m \x1b[2m(g)\x1b[0m",
  ]);
});

test("a link shows its address once", () => {
  assert.equal(shown('[docs](https://a.b/c_(d) "Title")'), "docs (https://a.b/c_(d))");
  assert.equal(shown("[https://a.b](https://a.b) <https://a.b> https://a.b."), "https://a.b https://a.b https://a.b.");
});

test("marks inside inline code, links and bold text are read as Markdown would", () => {
  assert.equal(shown("`**a**` ``b`c`` **d `**` e** [`f`](g) **[h](i)**"), "**a** b`c d ** e f (g) h (i)");
});

test("unmatched marks, escaped marks, images and names are drawn as typed", () => {
  for (const text of [
    "a `b",
    "a ``b` c",
    "**a",
    "a ** b ** c",
    "[a] (b)",
    "[a](b",
    "[a]()",
    "![a](b)",
    "item_text_stats and snake__case__name",
    "__init__",
    "2 * 3 * 4",
  ])
    assert.equal(shown(text), text);
  assert.equal(shown("\\*\\*a\\*\\* \\`b\\`"), "**a** `b`");
});

test("a mark can close on a later line of the same paragraph or item, but not past it", () => {
  assert.equal(shown("a `b\nc` and **d\ne**"), "a b\nc and d\ne");
  assert.equal(shown("- a `b\n  c` d"), "• a b\n  c d");
  assert.equal(shown("a `b\n\nc` d\n- e `f\n- g` h"), "a `b\n\nc` d\n• e `f\n• g` h");
});

test("a phrase that wraps is styled on each line, apart from its indent and marker", () => {
  assert.deepEqual(drawn("- a **b c d** e", 7), ["\x1b[2m• \x1b[0ma \x1b[1mb c\x1b[0m", "  \x1b[1md\x1b[0m e"]);
});

test("code keeps its spacing, and an unclosed fence is drawn as typed", () => {
  assert.equal(shown("```js\na    **b**\n\n  `c`\n```\nd"), "│ a    **b**\n│ \n│   `c`\nd");
  assert.equal(shown("```js\n**a**"), "```js\n│ **a**");
});

test("without color, inline code keeps its backticks", () => {
  assert.equal(shown("`a` **b**", 80, { noColor: true }), "`a` b");
});

test("no line is wider than the pane", () => {
  const markdown = `# 界界 \`code\` **bold**\n- **${"x".repeat(50)}** [text](https://a.b/${"y".repeat(60)})\n        - a \`b 界界界\`\n\`\`\`\n${"z ".repeat(40)}\n        ${"w".repeat(50)}\n\`\`\``;
  for (let columns = 6; columns <= 80; columns += 1)
    for (const line of drawn(markdown, columns))
      assert.ok(width(plain([line])) <= columns, `${columns}: ${plain([line])}`);
});
