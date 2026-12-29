import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import { attachArgv, issueCommandArgv } from "../../cli/tui/tabs.js";

test("the issue ID reaches the command as text, not shell syntax", () => {
  const [shell, ...args] = issueCommandArgv('printf %s "<issueId>"', "#7;$(echo x)");
  const output = execFileSync(shell, args, { env: { ...process.env, SHELL: "/bin/sh" }, input: "", encoding: "utf8" });
  assert.match(output, /#7;\$\(echo x\)/);
});

test("attaching runs claude with the session's ID as one argument", () => {
  const folder = mkdtempSync(join(tmpdir(), "issues-tui-"));
  writeFileSync(join(folder, "claude"), '#!/bin/sh\nprintf "%s|" "$@"\n', { mode: 0o755 });
  const [shell, ...args] = attachArgv("a1;$(echo x)");
  const env = { ...process.env, SHELL: "/bin/sh", HOME: folder, PATH: `${folder}:${process.env.PATH}` };
  writeFileSync(join(folder, ".profile"), `PATH="${folder}:$PATH"\n`);
  try {
    assert.match(execFileSync(shell, args, { env, input: "", encoding: "utf8" }), /attach\|a1;\$\(echo x\)\|/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

const EXPECT = "/usr/bin/expect";
const USE_THE_SHELL_THAT_FOLLOWS = `
  set timeout 10
  set interrupt [lindex $argv 0]
  spawn -noecho {*}[lrange $argv 1 end]
  expect "command ran"
  if {$interrupt} { send "\\003" }
  expect "prompt> " {} default { exit 1 }
  send "echo usable: \\$PWD\\r"
  expect -re {usable: /[^\r]*} {} default { exit 1 }
  send "exit\\r"
  expect eof
`;

const endings = [
  { ending: "succeeds", command: "/bin/echo command ran" },
  { ending: "fails", command: "/bin/sh -c 'echo command ran; exit 3'" },
  { ending: "is interrupted", command: "/bin/sh -c 'echo command ran; exec sleep 30'", interrupt: true },
];

describe("the tab's terminal once the command ends", { concurrency: true }, () => {
  for (const shell of ["/bin/zsh", "/bin/bash"]) {
    for (const { ending, command, interrupt = false } of endings) {
      const skip = ![EXPECT, shell].every(existsSync) && "needs expect and the shell";
      test(`a usable shell follows in ${shell} when the command ${ending}`, { skip }, async (t) => {
        const home = realpathSync(mkdtempSync(join(tmpdir(), "issues-tui-")));
        t.after(() => rmSync(home, { recursive: true, force: true }));
        for (const file of [".zshrc", ".bash_profile"]) writeFileSync(join(home, file), "PS1='prompt> '\n");
        const script = join(home, "use-shell.exp");
        writeFileSync(script, USE_THE_SHELL_THAT_FOLLOWS);
        const { stdout } = await promisify(execFile)(
          EXPECT,
          [script, Number(interrupt), ...issueCommandArgv(command, "#7")],
          { cwd: home, env: { PATH: process.env.PATH, HOME: home, SHELL: shell, TERM: "xterm" } },
        );
        assert.ok(stdout.includes(`usable: ${home}`), stdout);
        assert.doesNotMatch(stdout, /tty|Input\/output error/i);
      });
    }
  }
});
