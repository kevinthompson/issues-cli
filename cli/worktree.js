// `issues worktree`: opens a branch in a worktree of the repository holding a folder and returns its path and whether
// it was created. The worktree is the branch's existing one, else a new checkout at
// ~/.herdr/worktrees/<repository>/<branch>, where the Herdr app makes its own. A new worktree gets a copy of the main
// checkout's .claude/settings.local.json before the repository's worktreeSetup command runs. Progress goes to stderr,
// leaving stdout for the result main.js prints. Given an issue rather than a branch, `issues worktree` first marks it
// in progress when it's in triage, backlog or todo (main.js). Opening a space on the worktree is the panel's job
// (mod/issue-space.js).
import { spawn } from "node:child_process";
import { access, copyFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { exec, home } from "./herdr.js";
import { worktreeFor } from "../mod/worktree.js";
import { trackerSetting } from "../mod/trackers/setting.js";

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
const warn = (message) => console.error(`issues: ${message}`);
const progress = (message) => console.error(message);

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

async function isInstalled(command) {
  const result = await exec("sh", ["-c", 'command -v "$1"', "sh", command]).catch(() => null);
  return result?.code === 0;
}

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
async function trashLeftover(path) {
  if (!(await exists(path)) || (await exists(join(path, ".git")))) return;
  const trashed = join(home(), ".Trash", `${basename(path)}-${timestamp(new Date())}`);
  await rename(path, trashed);
  progress(`moved ${path}, left over from a removed worktree, to ${trashed}`);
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
async function newerDefault(main, localDefault, originDefault) {
  if (!(await hasRef(main, `refs/remotes/${originDefault}`))) return localDefault;
  if ((await git(main, ["merge-base", "--is-ancestor", localDefault, originDefault])).ok) return originDefault;
  if (!(await git(main, ["merge-base", "--is-ancestor", originDefault, localDefault])).ok) {
    warn(`${localDefault} and ${originDefault} have diverged; starting from ${localDefault}`);
  }
  return localDefault;
}

// A new branch starts from origin's default branch, fetched unless that happened in the last minute. A
// branch that can't be on origin yet (isNew) skips the fetch, and it and a branch in a repository without
// origin start from whichever of the local default branch and origin's copy from the last fetch is newer.
async function createWorktree({ branch, isNew, main, common, path }) {
  await trashLeftover(path);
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
    start = await newerDefault(main, localDefault, originDefault);
  }
  return gitOrFail(main, ["worktree", "add", "--no-track", "-b", branch, path, start]);
}

async function checkoutFolder({ branch, isNew, main, common }) {
  if ((await git(main, ["branch", "--show-current"])).out === branch) {
    throw new Error(`${branch} is checked out in the main checkout; switch it to main first`);
  }
  const existing = await worktreeFor(branch, { root: main, on: null });
  if (existing) {
    progress(`reusing ${existing.path}`);
    return { path: existing.path, created: false };
  }
  const path = join(home(), ".herdr/worktrees", basename(main), branchFolderName(branch));
  await createWorktree({ branch, isNew, main, common, path });
  return { path, created: true };
}

// The Herdr app starts commands without the person's shell profile, so the login shell supplies its PATH.
function runInLoginShell(command, cwd) {
  return new Promise((resolve) => {
    const shell = spawn(process.env.SHELL || "/bin/sh", ["-lc", command], { cwd, stdio: ["inherit", 2, "inherit"] });
    shell.on("error", () => resolve(false));
    shell.on("exit", (code) => resolve(code === 0));
  });
}

// A failed setup keeps the worktree, so the person can finish it by hand.
async function runWorktreeSetup(path, main) {
  const command = (await trackerSetting({ root: main, on: null }))?.worktreeSetup;
  if (!command) return;
  progress(`running worktreeSetup: ${command}`);
  if (!(await runInLoginShell(command, path))) {
    throw new Error(`worktreeSetup \`${command}\` failed in ${path}; kept the worktree`);
  }
}

// Git leaves the main checkout's git-ignored .claude/settings.local.json behind, so Claude sessions in the worktree
// would otherwise miss the person's own settings for the repository, such as the MCP servers they turned off.
async function copyLocalClaudeSettings(path, main) {
  const settings = join(".claude", "settings.local.json");
  if (!(await exists(join(main, settings)))) return;
  await mkdir(join(path, ".claude"), { recursive: true });
  await copyFile(join(main, settings), join(path, settings));
}

// A space's shell loads .envrc as soon as it opens. Content already allowed in the main checkout is trusted.
async function allowEnvrc(path, main) {
  if (!(await exists(join(path, ".envrc"))) || !(await isInstalled("direnv"))) return;
  const [worktreeEnvrc, mainEnvrc] = await Promise.all(
    [path, main].map((folder) => readFile(join(folder, ".envrc")).catch(() => null)),
  );
  if (!mainEnvrc || !worktreeEnvrc.equals(mainEnvrc)) {
    progress(`${path}/.envrc differs from the main checkout's; review it, then run \`direnv allow\` there`);
    return;
  }
  const status = await exec("direnv", ["status", "--json"], { cwd: main });
  const allowed = status.code === 0 ? JSON.parse(status.stdout)?.state?.foundRC?.allowed : null;
  if (allowed === 0) await exec("direnv", ["allow", path]);
}

export async function openWorktree({ cwd, branch, isNew = false }) {
  const commonDir = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!commonDir.ok) throw new Error("not in a git repository");
  const common = commonDir.out,
    main = dirname(common);
  const { path, created } = await checkoutFolder({ branch, isNew, main, common });
  if (created) {
    await copyLocalClaudeSettings(path, main);
    await runWorktreeSetup(path, main);
  }
  await allowEnvrc(path, main);
  return { path, created };
}
