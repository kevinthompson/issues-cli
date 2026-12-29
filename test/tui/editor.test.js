import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { createEditor } from "../../cli/tui/editor.js";
import { temporaryFolder } from "../support/repository.js";
import { issue } from "../support/tui.js";

const runInTerminal = (command, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });

const setEnvironment = (t, values) => {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  const assign = (each) =>
    Object.entries(each).forEach(([name, value]) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  assign(values);
  t.after(() => assign(before));
};

// An editor that runs `script` with the file's path as $1, and a function that edits `#1` with it.
function useEditor(t, script, { run = runInTerminal } = {}) {
  const path = join(temporaryFolder(t), "my-editor");
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  setEnvironment(t, { VISUAL: path, EDITOR: undefined });
  const saves = [];
  const editor = createEditor({ runInTerminal: run });
  const edit = (fields = {}, save = async (edits) => saves.push(edits)) =>
    editor.edit(issue("#1", { title: "Old title", body: "Old body", ...fields }), save);
  return { edit, saves, editor, path };
}

const edits = join(homedir(), ".local/share/issues/edits");
const drafts = () => (existsSync(edits) ? readdirSync(edits) : []);
let draftsBefore;
beforeEach(() => (draftsBefore = drafts().length));
const assertNothingKept = () => assert.equal(drafts().length, draftsBefore);

async function rejectionOf(promise) {
  const error = await promise.then(
    () => null,
    (reason) => reason,
  );
  assert.ok(error, "expected a rejection");
  return error;
}

test("the file is Markdown only the person can read, with the title, a blank line and the description", async (t) => {
  let seen;
  const run = async (_, args) => {
    const path = args.at(-1);
    const mode = (each) => statSync(each).mode & 0o777;
    seen = {
      text: readFileSync(path, "utf8"),
      modes: [mode(path), mode(dirname(path))],
      isMarkdown: /\.md$/.test(path),
    };
    return { code: 0, signal: null };
  };
  const { edit } = useEditor(t, "", { run });
  await edit();
  assert.deepEqual(seen, { text: "Old title\n\nOld body\n", modes: [0o600, 0o700], isMarkdown: true });
});

for (const [name, text, expected] of [
  ["a new title", "New title\n\nOld body\n", { title: "New title" }],
  ["a new description", "Old title\n\nNew\n\nbody\n", { body: "New\n\nbody" }],
  ["both, with Windows line endings", "New title\r\n\r\nNew\r\nbody\r\n", { title: "New title", body: "New\nbody" }],
  ["an emptied description", "Old title\n", { body: "" }],
]) {
  test(`${name} saves only what changed and removes the file`, async (t) => {
    const { edit, saves } = useEditor(t, `printf '%s' "$TEXT" > "$1"`);
    setEnvironment(t, { TEXT: text });
    assert.equal(await edit(), true);
    assert.deepEqual(saves, [expected]);
    assertNothingKept();
  });
}

for (const [name, fields] of [
  ["a description", {}],
  ["no description", { body: "" }],
  ["Windows line endings", { body: "One\r\ntwo" }],
  ["a line break in its title", { title: "One\ntwo" }],
]) {
  test(`an untouched issue with ${name} saves nothing and removes the file`, async (t) => {
    const { edit, saves } = useEditor(t, "exit 0");
    assert.equal(await edit(fields), false);
    assert.deepEqual(saves, []);
    assertNothingKept();
  });
}

test("an editor that exits with an error saves nothing, and keeps text only if it changed", async (t) => {
  const { edit, saves } = useEditor(t, `[ -z "$WRITE" ] || echo "New title" > "$1"; exit 3`);
  assert.match((await rejectionOf(edit())).message, /exited with error 3\. Nothing was saved/);
  assertNothingKept();

  setEnvironment(t, { WRITE: "1" });
  const { message, items, keepsText } = await rejectionOf(edit());
  assert.match(message, /Not saved: The editor exited with error 3\. Your text is kept in:/);
  assert.equal(readFileSync(items[0], "utf8"), "New title\n");
  assert.equal(keepsText, true);
  assert.deepEqual(saves, []);
});

test("text that can't be saved is kept, and the reason and its file are named", async (t) => {
  const { edit, editor } = useEditor(t, `echo "New title" > "$1"`);
  const error = await rejectionOf(
    edit({}, async () => {
      throw new Error("#1 changed in Beads while you were editing it");
    }),
  );
  assert.match(error.message, /Not saved: #1 changed in Beads while you were editing it\./);
  assert.equal(readFileSync(error.items[0], "utf8"), "New title\n");
  assert.deepEqual(editor.keptFiles(), error.items);
});

test("$VISUAL comes before $EDITOR, and either can have arguments", async (t) => {
  const { edit, saves, path } = useEditor(t, `[ "$1" = --wait ] && echo "Title from $2" > "$3"`);
  setEnvironment(t, { VISUAL: `${path} --wait 'the visual'`, EDITOR: `${path} --wait editor` });
  await edit();
  setEnvironment(t, { VISUAL: undefined });
  await edit();
  assert.deepEqual(
    saves.map(({ title }) => title),
    ["Title from the visual", "Title from editor"],
  );
});

test("an editor only the login shell knows of, or can find, is used", async (t) => {
  const { edit, saves, path } = useEditor(t, `echo "New title" > "$1"`);
  const shell = join(dirname(path), "shell");
  const setup = `export PATH="${dirname(path)}:$PATH" EDITOR=my-editor`;
  writeFileSync(shell, `#!/bin/sh\nunset VISUAL\n${setup}\neval "$2"\n`, { mode: 0o755 });
  setEnvironment(t, { SHELL: shell, VISUAL: undefined, EDITOR: undefined });
  assert.equal(await edit(), true);
  setEnvironment(t, { VISUAL: "my-editor" });
  assert.equal(await edit(), true);
  assert.equal(saves.length, 2);
});

test("without an editor, or with one that can't be started, the reason is given and nothing is kept", async (t) => {
  const { edit } = useEditor(t, "");
  setEnvironment(t, { VISUAL: "no-such-editor --wait" });
  assert.match((await rejectionOf(edit())).message, /"no-such-editor --wait" can't be started\. Nothing was saved/);
  setEnvironment(t, { VISUAL: undefined, EDITOR: undefined });
  assert.match((await rejectionOf(edit())).message, /No editor is set\. Set \$VISUAL or \$EDITOR/);
  assertNothingKept();
});
