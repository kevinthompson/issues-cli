// Editing an issue in a real terminal, with an editor that is a shell script.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRepository, temporaryFolder } from "../support/repository.js";

const EXPECT = "/usr/bin/expect";
const skip = !existsSync(EXPECT) && "needs expect";
const moduleAt = (path) => pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href;

const DRAWN = "\x1b[?2026h";
const ENTERED = "\x1b[?1049h";
const LEFT = "\x1b[?1049l";

// The TUI on a tracker that holds one issue and writes what's saved to $SAVED.
const PROGRAM = `
  import { writeFileSync } from "node:fs";
  import { useTracker } from "${moduleAt("../support/tracker.js")}";
  const stored = { id: "#1", title: "Old title", body: "Old body", status: "todo", priority: 0, labels: [], blockedBy: [], blocks: [] };
  useTracker({ after() {} }, {
    name: "Test", writable: true, get: async () => ({ ...stored }), list: async () => [{ ...stored }],
    update: async (_, edits) => { Object.assign(stored, edits); writeFileSync(process.env.SAVED, JSON.stringify(edits)); },
  });
  const { runTui } = await import("${moduleAt("../../cli/tui/index.js")}");
  await runTui();
`;

const START = `
  set timeout 20
  set stty_init "rows 24 columns 80"
  proc see {text} { expect $text {} default { puts "NOT SHOWN: $text"; exit 1 } }
  proc finish {} {
    expect eof {} default { puts "STILL RUNNING"; exit 1 }
    puts "\\nEXIT [lindex [wait] 3]"
  }
  spawn -noecho sh -c "stty -a; \\"\\$@\\"; code=\\$?; echo; echo AFTER; stty -a; exit \\$code" sh {*}$argv
  see "Old title"
`;

function runInTerminal(t, { editor, steps }) {
  const folder = temporaryFolder(t);
  const cwd = createRepository(folder);
  const file = (name, text, mode) => {
    writeFileSync(join(folder, name), text, { mode });
    return join(folder, name);
  };
  const saved = join(folder, "saved.json");
  const env = { ...process.env, SAVED: saved, VISUAL: file("editor", `#!/bin/sh\n${editor}\n`, 0o755) };
  const script = file("steps.exp", START + steps);
  const command = [process.execPath, "--input-type=module", "-e", PROGRAM];
  return new Promise((resolve) => {
    execFile(EXPECT, [script, ...command], { cwd, env }, (_, output) => {
      resolve({ output, saved: existsSync(saved) ? JSON.parse(readFileSync(saved, "utf8")) : null });
    });
  });
}

const between = (text, start, end) => {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, text);
  return text.slice(from, text.indexOf(end, from));
};

function assertModesRestored(output) {
  const [before, after] = [output.slice(0, output.indexOf(ENTERED)), output.slice(output.lastIndexOf("AFTER"))];
  for (const mode of ["icanon", "echo", "isig"]) {
    const setting = new RegExp(`(?<![\\w-])${mode}\\b`);
    assert.match(before, setting);
    assert.match(after, setting, output);
  }
}

const TYPED_TITLE = 'echo READY; read -r line; echo "$line" > "$1"; sleep 2.5; echo DONE';

describe("editing an issue in a terminal", { concurrency: true, skip }, () => {
  test("the editor has the terminal to itself, and the TUI's screen, keys, mouse and size work after it", async (t) => {
    const steps = `
      send e
      see READY
      send "q new title\\r"
      see DONE
      see "Saved #1"
      see "refresh"
      send "\\x1b\\[<0;5;5M"
      see "PROPERTIES"
      send q
      finish
    `;
    const editor = `stty rows 30 columns 90; ${TYPED_TITLE}`;
    const { output, saved } = await runInTerminal(t, { editor, steps });
    assert.deepEqual(saved, { title: "q new title", body: "" });
    const whileEditing = between(output, "READY", "DONE");
    assert.ok(!whileEditing.includes(DRAWN), whileEditing);
    const afterwards = output.slice(output.indexOf("DONE"));
    assert.ok(afterwards.includes(ENTERED));
    assert.ok(afterwards.includes("─".repeat(90)), "drawn at the new size");
    assert.match(output, /EXIT 0/);
    assertModesRestored(output);
  });

  test("Ctrl+C in the editor doesn't close the TUI", async (t) => {
    const steps = `
      send e
      see READY
      send "\\x03"
      see "Nothing was saved"
      send q
      finish
    `;
    const { output, saved } = await runInTerminal(t, { editor: "echo READY; sleep 20", steps });
    assert.equal(saved, null);
    assert.match(output, /EXIT 0/);
    assertModesRestored(output);
  });

  test("ending the TUI stops the editor, restores the terminal and says where the text is kept", async (t) => {
    const steps = `
      send e
      see READY
      exec pkill -TERM -P [exp_pid]
      finish
    `;
    const editor = 'stty raw -echo; echo "New title" > "$1"; echo READY; exec sleep 20';
    const { output, saved } = await runInTerminal(t, { editor, steps });
    assert.equal(saved, null);
    const [, kept] = output.match(/is kept in (\S+)/) ?? assert.fail(output);
    assert.equal(readFileSync(kept, "utf8"), "New title\n");
    assert.ok(!output.slice(output.indexOf("READY")).includes(DRAWN));
    assert.ok(output.lastIndexOf(LEFT) > output.indexOf("READY"));
    assert.match(output, /EXIT 0/);
    assertModesRestored(output);
  });

  test("an editor that dies in raw mode leaves the terminal as it was", async (t) => {
    const steps = `
      send e
      see "stopped by SIGKILL"
      send q
      finish
    `;
    const { output } = await runInTerminal(t, { editor: "stty raw -echo; kill -9 $$", steps });
    assert.match(output, /EXIT 0/);
    assertModesRestored(output);
  });
});
