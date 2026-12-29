import assert from "node:assert/strict";
import { test } from "node:test";
import { inputReader } from "../../cli/tui/input.js";

test("keys, clicks and the wheel are read from one chunk", () => {
  assert.deepEqual(inputReader()("j\x1b[A\x1b[<0;5;3M\x1b[<0;5;3m\x1b[<65;1;1M\r"), [
    { key: "j" },
    { key: "up" },
    { mouse: { column: 4, row: 2 } },
    { key: "wheeldown" },
    { key: "enter" },
  ]);
});

test("pasted text never acts as keys, even across chunks", () => {
  const read = inputReader();
  assert.deepEqual(read("\x1b[200~wy"), []);
  assert.deepEqual(read("wy\x1b[201~r"), [{ key: "r" }]);
});
