import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRepository, git, temporaryFolder } from "../support/repository.js";
import { readSettings, writeSettings } from "../support/settings.js";

const EXPECT = "/usr/bin/expect";
const skip = !existsSync(EXPECT) && "needs expect";
const ISSUES = fileURLToPath(new URL("../../bin/issues", import.meta.url));
const TUI = pathToFileURL(fileURLToPath(new URL("../../cli/tui/index.js", import.meta.url))).href;

const ENTERED = "\x1b[?1049h";
const RESTORED = ["\x1b[?1000l", "\x1b[?1006l", "\x1b[?2004l", "\x1b[?7h", "\x1b[?25h", "\x1b[?1049l"];

// Waits for the TUI to draw `shown`, ends it with the last argument's action, and reports how it exited and whether
// the terminal echoes what's typed again.
const END_THE_TUI = `
  set timeout 15
  set action [lindex $argv 0]
  set shown [lindex $argv 1]
  set stty_init "rows 24 columns 80"
  spawn -noecho {*}[lrange $argv 2 end]
  expect $shown {} default { puts "NOT SHOWN"; exit 1 }
  if {[string match "SIG*" $action]} {
    exec kill -s [string range $action 3 end] [exp_pid]
  } elseif {$action ne "none"} {
    send -- $action
  }
  expect eof {} default { puts "STILL RUNNING"; exit 1 }
  puts "\\nEXIT [lindex [wait] 3]"
`;

function repositoryWithoutTracker(t) {
  const repository = createRepository(temporaryFolder(t));
  git(repository, "remote", "add", "origin", "https://github.com/owner/name.git");
  writeSettings({ repos: {} });
  return repository;
}

function runInTerminal(t, { action, shown = "has no issue tracker", command }) {
  const repository = repositoryWithoutTracker(t);
  const script = join(temporaryFolder(t), "end.exp");
  writeFileSync(script, END_THE_TUI);
  return new Promise((resolve) => {
    execFile(EXPECT, [script, action, shown, ...command], { cwd: repository }, (_, output) =>
      resolve({ output, repository }),
    );
  });
}

function assertRestored(output) {
  const entered = output.indexOf(ENTERED);
  assert.notEqual(entered, -1, output);
  for (const sequence of RESTORED) assert.ok(output.lastIndexOf(sequence) > entered, JSON.stringify(output));
  const left = output.indexOf("\x1b[?1049l");
  assert.doesNotMatch(output.slice(left), /\x1b\[\?2026h/);
}

describe("the terminal is restored", { concurrency: true, skip }, () => {
  const command = [process.execPath, ISSUES, "tui"];
  for (const [name, action] of [
    ["quitting", "q"],
    ["Ctrl+C", "\x03"],
    ["SIGTERM", "SIGTERM"],
    ["SIGHUP", "SIGHUP"],
    ["SIGINT", "SIGINT"],
  ]) {
    test(`after ${name}`, async (t) => {
      const { output } = await runInTerminal(t, { action, command });
      assertRestored(output);
      assert.match(output, /EXIT 0/);
    });
  }

  for (const [name, failure] of [
    ["a thrown error", 'throw new Error("it broke")'],
    ["an unhandled rejection", 'Promise.reject(new Error("it broke"))'],
  ]) {
    test(`after ${name}, which is then printed`, async (t) => {
      const program = `import { runTui } from "${TUI}"; setTimeout(() => { ${failure} }, 1500); await runTui();`;
      const command = [process.execPath, "--input-type=module", "-e", program];
      const { output } = await runInTerminal(t, { action: "none", command });
      assertRestored(output);
      assert.match(output.slice(output.indexOf("\x1b[?1049l")), /it broke/);
      assert.match(output, /EXIT 1/);
    });
  }
});

test("a wrapper's adapter gives the TUI the folder to follow", { skip }, async (t) => {
  const followed = createRepository(temporaryFolder(t), { name: "followed" });
  const adapter = `{ isShowing: async () => true, folderToFollow: async () => ${JSON.stringify(followed)} }`;
  const program = `import { runTui } from "${TUI}"; await runTui({ adapter: ${adapter} });`;
  const command = [process.execPath, "--input-type=module", "-e", program];
  const { output } = await runInTerminal(t, { action: "q", shown: "followed has no issue tracker", command });
  assert.match(output, /EXIT 0/);
});

test("quitting while an action runs restores the terminal at once and finishes the action", { skip }, async (t) => {
  const folder = temporaryFolder(t);
  writeFileSync(join(folder, "gh"), "#!/bin/sh\nsleep 0.5\n", { mode: 0o755 });
  const command = ["env", `PATH=${folder}:${process.env.PATH}`, process.execPath, ISSUES, "tui"];
  const chooseGitHubThenQuit = "j\rq";
  const { output, repository } = await runInTerminal(t, { action: chooseGitHubThenQuit, command });
  assertRestored(output);
  assert.match(output.slice(output.indexOf("\x1b[?1049l")), /Checking GitHub Issues….*closes when that's done/);
  assert.match(output, /EXIT 0/);
  assert.equal(readSettings().repos[repository].tracker, "github");
});

test("bare issues opens the TUI in a terminal", { skip }, async (t) => {
  const { output } = await runInTerminal(t, { action: "q", command: [process.execPath, ISSUES] });
  assertRestored(output);
  assert.match(output, /EXIT 0/);
});

test("bare issues without a terminal prints the usage and exits with 2", (t) => {
  const cwd = repositoryWithoutTracker(t);
  const { status, stdout, stderr } = spawnSync(process.execPath, [ISSUES], { cwd, input: "", encoding: "utf8" });
  assert.equal(status, 2);
  assert.match(stderr, /^Usage: issues/);
  assert.equal(stdout, "");
});

test("issues tui without a terminal says that it needs one and fails", (t) => {
  const cwd = repositoryWithoutTracker(t);
  const { status, stdout, stderr } = spawnSync(process.execPath, [ISSUES, "tui"], { cwd, input: "", encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /needs a terminal/);
  assert.equal(stdout, "");
});
