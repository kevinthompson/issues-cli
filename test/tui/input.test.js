import assert from "node:assert/strict";
import { test } from "node:test";
import { inputReader } from "../../cli/tui/input.js";

test("keys, clicks and the wheel are read from one chunk", () => {
  assert.deepEqual(inputReader().read("j\x1b[A\x1b[<0;5;3M\x1b[<0;5;3m\x1b[<65;1;1M\r"), [
    { key: "j" },
    { key: "up" },
    { mouse: { column: 4, row: 2 } },
    { key: "wheeldown" },
    { key: "enter" },
  ]);
});

test("pasted text never acts as keys, even across chunks", () => {
  const { read } = inputReader();
  assert.deepEqual(read("\x1b[200~wy"), []);
  assert.deepEqual(read("wy\x1b[201~r"), [{ key: "r" }]);
});

const ANSWERS = [
  "\x1b]11;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]11;rgb:FF/FF/FF\x07",
  "\x1b]11;rgba:ffff/ffff/ffff/ffff\x07",
];

test("the terminal's background is read, and never as keys, wherever its answer is split", () => {
  for (const answer of ANSWERS) {
    for (let at = 0; at <= answer.length; at += 1) {
      const { read } = inputReader({ expectsAnswer: () => true });
      const events = [...read(`j${answer.slice(0, at)}`), ...read(`${answer.slice(at)}k`)];
      assert.deepEqual(events, [{ key: "j" }, { background: 1 }, { key: "k" }], `split at ${at}`);
    }
    const { read } = inputReader({ expectsAnswer: () => true });
    assert.deepEqual([...answer].flatMap(read), [{ background: 1 }]);
  }
});

test("an answer cut short doesn't take the keys after it", () => {
  for (const cut of ["\x1b]", "\x1b]11;", "\x1b]11;rgb:ffff/ff"]) {
    const { read } = inputReader();
    assert.deepEqual([...read(cut), ...read("j"), ...read("\x03")], [{ key: "j" }, { key: "interrupt" }]);
  }
});

test("escape is read at once, or when nothing follows it while an answer is expected", () => {
  assert.deepEqual(inputReader().read("\x1b"), [{ key: "escape" }]);
  const { read, releaseEscape } = inputReader({ expectsAnswer: () => true });
  assert.deepEqual(read("\x1b"), []);
  assert.deepEqual(releaseEscape(), [{ key: "escape" }]);
  assert.deepEqual(releaseEscape(), []);
  assert.deepEqual([...read("\x1b"), ...read("[A")], [{ key: "up" }]);
});
