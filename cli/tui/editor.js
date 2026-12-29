// Edits an issue's title and body in the person's editor, through a Markdown file with the title on its first line, a
// blank line and then the body. The file is in a folder only the person can read, which also covers the copies an
// editor makes beside it. It's removed once its text is saved or unchanged, and otherwise kept.
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { loginShellVariables } from "./login-shell.js";

const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/g;
const CANNOT_START = new Set([126, 127]);
const NO_EDITOR = "No editor is set. Set $VISUAL or $EDITOR to the command that opens yours";

const sentence = (text) => (text.endsWith(".") ? text : `${text}.`);

const draftsFolder = () => join(homedir(), ".local/share/issues/edits");

const withPlainLineEndings = (text) => text.replace(/\r\n?/g, "\n");
const trimBody = (body) => body.replace(/^(?:[ \t]*\n)+/, "").trimEnd();

// The issue's text as the file holds it, so an untouched file always reads back as unchanged.
const textOf = ({ title, body }) => ({
  title: title.replace(LINE_BREAKS, " ").trim(),
  body: trimBody(withPlainLineEndings(body ?? "")),
});

const fileText = ({ title, body }) => (body ? `${title}\n\n${body}\n` : `${title}\n`);

function parse(contents) {
  const [title, ...rest] = withPlainLineEndings(contents.replace(/^\ufeff/, "")).split("\n");
  return { title: title.trim(), body: trimBody(rest.join("\n")) };
}

function editsBetween(before, after) {
  const changed = Object.keys(after).filter((field) => after[field] !== before[field]);
  return changed.length ? Object.fromEntries(changed.map((field) => [field, after[field]])) : null;
}

// Prefers the TUI's own environment. The login shell's is slower to read, and is what a terminal app may not have
// passed on: which editor to use, or the PATH that finds it.
async function openEditor(path, runInTerminal) {
  const own = process.env.VISUAL || process.env.EDITOR;
  // The shell splits the command into its arguments, as it does for git.
  const open = (command, env) =>
    runInTerminal("/bin/sh", ["-c", `${command} "$@"`, command, path], { ...process.env, ...env });
  let command = own;
  let result = own ? await open(own) : null;
  if (!result || CANNOT_START.has(result.code)) {
    const shell = await loginShellVariables(["VISUAL", "EDITOR", "PATH"]).catch((error) => {
      if (!own) throw new Error(`${sentence(NO_EDITOR)} ${error.message}`);
      return null;
    });
    command = own || shell.VISUAL || shell.EDITOR;
    if (!command) throw new Error(NO_EDITOR);
    if (shell && (!own || shell.PATH !== process.env.PATH)) result = await open(command, { PATH: shell.PATH });
  }
  if (CANNOT_START.has(result.code)) throw new Error(`The editor "${command}" can't be started`);
  if (result.signal) throw new Error(`The editor was stopped by ${result.signal}`);
  if (result.code !== 0) throw new Error(`The editor exited with error ${result.code}`);
}

async function createDraft(id, text) {
  await mkdir(draftsFolder(), { recursive: true, mode: 0o700 });
  await chmod(draftsFolder(), 0o700);
  const folder = await mkdtemp(join(draftsFolder(), "edit-"));
  const path = join(folder, `${basename(id).replace(/[^\w-]/g, "") || "issue"}.md`);
  await writeFile(path, text, { mode: 0o600, flag: "wx" });
  return path;
}

/**
 * @param {object} options
 * @param {(command: string, args: string[], env: object) => Promise<{ code: number | null, signal: string | null }>} options.runInTerminal
 *   Runs a program that takes over the terminal, and rejects when its result mustn't be used, such as when the TUI is
 *   being closed.
 */
export function createEditor({ runInTerminal }) {
  const drafts = new Set();

  async function removeDraft(path) {
    await rm(dirname(path), { recursive: true, force: true });
    drafts.delete(path);
  }

  // Passes what the person changed, { title, body } without what's the same, to `save`, and resolves to whether there
  // was anything to save. When text can't be saved, the error's `items` name the file that keeps it.
  async function edit(issue, save) {
    const before = textOf(issue);
    const path = await createDraft(issue.id, fileText(before));
    drafts.add(path);
    let problem = null;
    await openEditor(path, runInTerminal).catch((error) => (problem = error));

    const contents = await readFile(path, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw keeping(path, error);
    });
    const edits = contents === null ? null : editsBetween(before, parse(contents));
    if (!edits) {
      await removeDraft(path);
      if (problem) throw new Error(`${sentence(problem.message)} Nothing was saved.`);
      if (contents === null) throw new Error("The edited file is gone. Nothing was saved.");
      return false;
    }
    try {
      if (problem) throw problem;
      await save(edits);
    } catch (error) {
      throw keeping(path, error);
    }
    await removeDraft(path);
    return true;
  }

  // The files that still hold text, including one being edited.
  return { edit, keptFiles: () => [...drafts] };
}

const keeping = (path, error) =>
  Object.assign(new Error(`Not saved: ${sentence(error.message)} Your text is kept in:`, { cause: error }), {
    items: [path],
    keepsText: true,
  });
