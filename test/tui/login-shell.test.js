import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findInLoginShell, loginShellVariables } from "../../cli/tui/login-shell.js";
import { temporaryFolder } from "../support/repository.js";

// A login shell that sets EDITOR, having printed something of its own first.
function useShell(t) {
  const shell = join(temporaryFolder(t), "shell");
  writeFileSync(shell, '#!/bin/sh\necho welcome\nunset VISUAL\nexport EDITOR="code --wait"\neval "$2"\n', {
    mode: 0o755,
  });
  const { SHELL } = process.env;
  process.env.SHELL = shell;
  t.after(() => (process.env.SHELL = SHELL));
}

test("variables only the login shell sets are read, and one that isn't set is empty", async (t) => {
  useShell(t);
  assert.deepEqual(await loginShellVariables(["VISUAL", "EDITOR"]), { VISUAL: "", EDITOR: "code --wait" });
});

test("a command is found by its path, and a missing one is null", async (t) => {
  useShell(t);
  assert.equal(await findInLoginShell("ls"), "/bin/ls");
  assert.equal(await findInLoginShell("no-such-command"), null);
});
