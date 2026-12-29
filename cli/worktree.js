// `issues worktree`: opens a branch in a worktree of the repository holding a folder and returns its path and whether
// it was created. The worktree is the branch's existing one, wherever it is, else a new checkout at
// <worktreeFolder>/<repository>/<branch> (core/trackers/setting.js), where the repository's worktreeSetup command then
// runs. Given an issue rather than a branch, openIssueWorktree first marks it in progress when it's in triage, backlog
// or todo. Opening the worktree in an app is the client's job. Progress goes to `output`: stderr by default, leaving
// stdout for the result main.js prints, or nowhere with NO_OUTPUT, for a caller that draws on the terminal itself.
import { spawn } from "node:child_process";
import { access, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { exec, home } from "../core/host.js";
import { isUnstarted, needsNewBranch } from "../core/issue.js";
import { worktreeFor } from "../core/worktree.js";
import { trackerSetting, worktreeFolder } from "../core/trackers/setting.js";
import { startIssue } from "./change.js";
import { findIssueToWork } from "./issue-lookup.js";

const GIT_TIMEOUT_MS = 10 * 60 * 1000;
const RECENT_FETCH_MS = 60 * 1000;
const FETCH_RETRY_DELAY_MS = 2000;
const FETCHED_MARKER = "issues-worktree-fetched";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lastLine = (text) => text.trim().split("\n").pop();
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const STDERR_OUTPUT = { report: (message) => console.error(message), setupStdio: ["inherit", 2, "inherit"] };
export const NO_OUTPUT = { report() {}, setupStdio: "ignore" };

async function git(cwd, args) {
  const result = await exec("git", args, { cwd, timeout: GIT_TIMEOUT_MS });
  return { ok: result.code === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}

async function gitOrFail(cwd, args) {
  const result = await git(cwd, args);
  if (!result.ok) throw new Error(lastLine(result.err) || `git ${args[0]} failed`);
  return result.out;
}

const hasRef = async (cwd, ref) => (await git(cwd, ["show-ref", "--quiet", "--verify", ref])).ok;

const branchFolderName = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

function timestamp(date) {
  const parts = [
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  ];
  return parts.map((part) => String(part).padStart(2, "0")).join("");
}

// A removed worktree's background setup can recreate its folder after the removal. No checkout lives there.
async function trashLeftover(path, { report }) {
  if (!(await exists(path)) || (await exists(join(path, ".git")))) return;
  const trashed = join(home(), ".Trash", `${basename(path)}-${timestamp(new Date())}`);
  await rename(path, trashed);
  report(`moved ${path}, left over from a removed worktree, to ${trashed}`);
}

async function fetchedRecently(marker) {
  const marked = await stat(marker).catch(() => null);
  return Boolean(marked) && Date.now() - marked.mtimeMs < RECENT_FETCH_MS;
}

// Concurrent fetches in one repository can fail to lock refs, so a failure waits for the other fetch and
// retries once. A repository without origin, such as one tracked in Beads, has nothing to fetch.
async function fetchOrigin(main, marker) {
  if (await fetchedRecently(marker)) return;
  if (!(await git(main, ["remote", "get-url", "origin"])).ok) return;
  let fetch = await git(main, ["fetch", "-q", "origin"]);
  if (!fetch.ok) {
    await sleep(FETCH_RETRY_DELAY_MS);
    if (await fetchedRecently(marker)) return;
    fetch = await git(main, ["fetch", "-q", "origin"]);
    if (!fetch.ok) throw new Error(`couldn't fetch origin: ${lastLine(fetch.err)}`);
  }
  await writeFile(marker, "");
}

// The newer of the local default branch and origin's copy, by ancestry: where others push, origin's is
// ahead; where branches merge locally first, the local one is.
async function newerDefault(main, localDefault, originDefault, { report }) {
  if (!(await hasRef(main, `refs/remotes/${originDefault}`))) return localDefault;
  if ((await git(main, ["merge-base", "--is-ancestor", localDefault, originDefault])).ok) return originDefault;
  if (!(await git(main, ["merge-base", "--is-ancestor", originDefault, localDefault])).ok) {
    report(`issues: ${localDefault} and ${originDefault} have diverged; starting from ${localDefault}`);
  }
  return localDefault;
}

// A new branch starts from origin's default branch, fetched unless that happened in the last minute. A
// branch that can't be on origin yet (isNew) skips the fetch, and it and a branch in a repository without
// origin start from whichever of the local default branch and origin's copy from the last fetch is newer.
async function createWorktree({ branch, isNew, main, common, path, output }) {
  await trashLeftover(path, output);
  if (!isNew) await fetchOrigin(main, join(common, FETCHED_MARKER));
  const originDefault = (await git(main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).out || "origin/main";
  const localDefault = originDefault.replace(/^origin\//, "");
  if (await hasRef(main, `refs/heads/${branch}`)) {
    return gitOrFail(main, ["worktree", "add", path, branch]);
  }
  if (await hasRef(main, `refs/remotes/origin/${branch}`)) {
    return gitOrFail(main, ["worktree", "add", "--track", "-b", branch, path, `origin/${branch}`]);
  }
  let start = originDefault;
  const originHasDefault = await hasRef(main, `refs/remotes/${originDefault}`);
  if ((isNew || !originHasDefault) && (await hasRef(main, `refs/heads/${localDefault}`))) {
    start = await newerDefault(main, localDefault, originDefault, output);
  }
  return gitOrFail(main, ["worktree", "add", "--no-track", "-b", branch, path, start]);
}

async function checkoutFolder({ branch, isNew, main, common, output }) {
  if ((await git(main, ["branch", "--show-current"])).out === branch) {
    throw new Error(`${branch} is checked out in the main checkout; switch it to main first`);
  }
  const existing = await worktreeFor(branch, { root: main, on: null });
  if (existing) {
    output.report(`reusing ${existing.path}`);
    return { path: existing.path, created: false };
  }
  const folder = await worktreeFolder({ root: main, on: null });
  const path = join(folder, basename(main), branchFolderName(branch));
  await createWorktree({ branch, isNew, main, common, path, output });
  return { path, created: true };
}

// An app may start the CLI without the person's shell profile, so the login shell supplies its PATH.
function runInLoginShell(command, cwd, stdio) {
  return new Promise((resolve) => {
    const shell = spawn(process.env.SHELL || "/bin/sh", ["-lc", command], { cwd, stdio });
    shell.on("error", () => resolve(false));
    shell.on("exit", (code) => resolve(code === 0));
  });
}

// A failed setup keeps the worktree, so the person can finish it by hand.
async function runWorktreeSetup(path, main, { report, setupStdio }) {
  const command = (await trackerSetting({ root: main, on: null }))?.worktreeSetup;
  if (!command) return;
  report(`running worktreeSetup: ${command}`);
  if (!(await runInLoginShell(command, path, setupStdio))) {
    throw new Error(`worktreeSetup \`${command}\` failed in ${path}; kept the worktree`);
  }
}

export async function openWorktree({ cwd, branch, isNew = false, output = STDERR_OUTPUT }) {
  const commonDir = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!commonDir.ok) throw new Error("not in a git repository");
  const common = commonDir.out,
    main = dirname(common);
  const { path, created } = await checkoutFolder({ branch, isNew, main, common, output });
  if (created) await runWorktreeSetup(path, main, output);
  return { path, created };
}

async function startBeforeOpening(tracker, issue, { report }) {
  try {
    await startIssue(tracker, issue.id);
    report(`Started ${issue.id}`);
  } catch (error) {
    report(`issues: couldn't mark ${issue.id} in progress: ${error.message}; opening its worktree anyway`);
  }
}

export async function openIssueWorktree({ cwd, tracker, id, output = STDERR_OUTPUT }) {
  const issue = await findIssueToWork(tracker, id);
  output.report(`${issue.id} is on ${issue.branch}`);
  if (isUnstarted(issue)) await startBeforeOpening(tracker, issue, output);
  return openWorktree({ cwd, branch: issue.branch, isNew: needsNewBranch(issue), output });
}
