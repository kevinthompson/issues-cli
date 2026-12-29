// `issues cleanup`: removes what a finished issue leaves on this computer: its worktree, its local branch and the
// finished background Claude sessions that ran in the worktree. inspectCleanup says what an issue's cleanup would
// remove and every reason it can't go ahead, listCleanups does so for each worktree on an issue's branch, and
// cleanUp removes it. Only a worktree on the issue's own branch or its pull request's counts, never the main checkout.
//
// A background session that cleans up the worktree it runs in is still writing its last message, so
// startCleanupAfterSession leaves a detached `issues cleanup <id> --after-session <session>` behind, which waits with
// waitUntilDone, inspects everything again and writes what it did to cleanupLog.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { exec, folderNames, home, readTextFile } from "../core/host.js";
import { STATUS_LABELS } from "../core/issue.js";
import { mainCheckout } from "../core/repository.js";
import { originRepoName } from "../core/trackers/linear.js";
import { checkouts, MAIN_BRANCHES } from "../core/worktree.js";
import { claudeSessions, isInside } from "./claude-sessions.js";
import { git, localMainBranch, pullRequestOf } from "./finish.js";

const REMOVAL_TIMEOUT_MS = 10 * 60 * 1000;
const SESSION_POLL_MS = 10 * 1000;
const SESSION_LIMIT_MS = 30 * 60 * 1000;
const FINISHED_STATES = ["done", "stopped"];
const ALL_GROUPS = new Set(["backlog", "done", "canceled"]);
const FINISHED_STATUSES = ["done", "canceled"];

export const cleanupLog = () => join(home(), ".local/share/issues/cleanup.log");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lastLine = (text) => text.trim().split("\n").pop();
const resolved = (path) => realpath(path).catch(() => path);
const sessionName = ({ id, name, pid }) => [id ?? `process ${pid}`, name && `(${name})`].filter(Boolean).join(" ");

// The branches the issue's work can be on: its own, and those of its pull requests in this repository.
async function branchesOf(issue, tracker, main) {
  const repository = tracker.repo ?? (await originRepoName(main));
  const pullRequests = (issue.pullRequests ?? []).filter(({ repo, fullRepo }) => (fullRepo ?? repo) === repository);
  const branches = [issue.branch, ...pullRequests.map((pullRequest) => pullRequest.branch)];
  return branches.filter((branch) => branch && !MAIN_BRANCHES.includes(branch));
}

async function mergeProblem(branch, head, main) {
  const isIn = async (ref) => (await git(main, "merge-base", "--is-ancestor", head, ref)).ok;
  const mainBranch = await localMainBranch(main);
  if (!mainBranch) return "There is no local main branch to compare the branch with.";
  if ((await isIn(`refs/heads/${mainBranch}`)) || (await isIn(`refs/remotes/origin/${mainBranch}`))) return null;
  const pullRequest = await pullRequestOf(branch, main);
  if (pullRequest?.state !== "MERGED") {
    const open = pullRequest?.state === "OPEN" ? `; its pull request is still open: ${pullRequest.url}` : "";
    return `${branch} isn't merged into ${mainBranch}${open}.`;
  }
  if (!MAIN_BRANCHES.includes(pullRequest.baseRefName))
    return `${branch}'s pull request was merged into ${pullRequest.baseRefName}, not ${mainBranch}: ${pullRequest.url}`;
  if (pullRequest.headRefOid === head || (await isIn(pullRequest.headRefOid))) return null;
  return `${branch} has commits its merged pull request doesn't: ${pullRequest.url}`;
}

// What stops git from removing the worktree without losing files. Git doesn't count ignored files, so it would
// delete another worktree in an ignored folder of this one.
async function worktreeProblems(path, checkoutList) {
  const status = await git(path, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none");
  if (!status.ok) return [`Couldn't check ${path} for uncommitted changes: ${lastLine(status.err)}`];
  const problems = status.out ? ["The worktree has uncommitted or untracked files."] : [];
  const nested = checkoutList.filter((checkout) => checkout.path !== path && isInside(checkout.path, path));
  if (nested.length) problems.push(`Another checkout is inside it: ${nested.map((each) => each.path).join(", ")}`);
  const gitFolder = (await git(path, "rev-parse", "--absolute-git-dir")).out;
  if ((await readTextFile(join(gitFolder, "locked"))) !== null)
    problems.push("The worktree is locked with git worktree lock.");
  const submoduleFolders = await folderNames(join(gitFolder, "modules")).catch(() => []);
  const trackedFiles = await git(path, "ls-files", "--stage");
  if (submoduleFolders.length || !trackedFiles.ok || /^160000 /m.test(trackedFiles.out))
    problems.push("The worktree has submodules, which git won't remove it with.");
  return problems;
}

// This computer's Claude sessions with their folders resolved, as { list } or { error }; the list is empty without
// Claude Code.
async function readSessions(claude, main) {
  try {
    const list = (await claude.list(main, { finished: true })) ?? [];
    if (list.some((session) => typeof session?.cwd !== "string"))
      throw new Error("claude listed a session without its folder");
    return { list: await Promise.all(list.map(async (session) => ({ ...session, cwd: await resolved(session.cwd) }))) };
  } catch (error) {
    return { error: error.message };
  }
}

// The sessions in the worktree: { finished: the background ones to remove, own: the background session running this
// command, problems }.
async function sessionsIn(path, sessions) {
  if (sessions.error)
    return { finished: [], own: null, problems: [`Couldn't list Claude's sessions: ${sessions.error}`] };
  const folder = await resolved(path);
  const inWorktree = sessions.list.filter((session) => isInside(session.cwd, folder));
  const ownId = process.env.CLAUDE_CODE_SESSION_ID;
  const own = ownId ? inWorktree.find((session) => session.sessionId === ownId) : undefined;
  const isListed = sessions.list.some((session) => session.sessionId === ownId);
  const problems = [];
  if (own && own.kind !== "background")
    problems.push("This interactive Claude session runs in the worktree: end it, then clean up from another checkout.");
  if (ownId && !isListed && isInside(await resolved(process.cwd()), folder))
    problems.push("This Claude session runs in the worktree, and Claude Code doesn't list it to wait for.");
  const others = inWorktree.filter((session) => session !== own);
  const finished = others.filter(
    ({ kind, id, state }) => kind === "background" && id && FINISHED_STATES.includes(state),
  );
  for (const session of others.filter((each) => !finished.includes(each))) {
    problems.push(
      session.kind === "background"
        ? `Background Claude session ${sessionName(session)} is ${session.state ?? "running"} in the worktree.`
        : `Interactive Claude session ${sessionName(session)} is using the worktree.`,
    );
  }
  return { finished, own: own?.kind === "background" ? own : null, problems };
}

async function inspectWorktree({ issue, worktree, checkoutList, sessions, main }) {
  const { path, branch } = worktree;
  const head = (await git(main, "rev-parse", "--verify", `refs/heads/${branch}`)).out;
  const [unmerged, unsafe, inUse] = await Promise.all([
    mergeProblem(branch, head, main),
    worktreeProblems(path, checkoutList),
    sessionsIn(path, sessions),
  ]);
  const problems = [
    ...(issue.status === "done" ? [] : [`${issue.id} is ${STATUS_LABELS[issue.status] ?? issue.status}, not Done.`]),
    ...(unmerged ? [unmerged] : []),
    ...unsafe,
    ...inUse.problems,
  ];
  return { issue, path, branch, head, main, finishedSessions: inUse.finished, ownSession: inUse.own, problems };
}

// What cleaning up the issue would remove, and in `problems` every reason it can't.
export async function inspectCleanup({ issue, tracker, project, claude = claudeSessions() }) {
  const main = await mainCheckout(project.root, project.on);
  const [[mainEntry, ...linked], branches] = await Promise.all([checkouts(main), branchesOf(issue, tracker, main)]);
  const worktree = branches.map((branch) => linked.find((each) => each.branch === branch)).find(Boolean);
  if (!worktree) {
    const inMain = branches.includes(mainEntry?.branch);
    const problem = inMain
      ? `${mainEntry.branch} is checked out in the main checkout, which is never removed.`
      : `${issue.id} has no worktree.`;
    return { issue, path: null, branch: null, problems: [problem] };
  }
  const sessions = await readSessions(claude, main);
  return inspectWorktree({ issue, worktree, checkoutList: [mainEntry, ...linked], sessions, main });
}

// The IDs a branch's name could hold, as the tracker's own branch names do.
function issueIdsNamedBy(branch, { kind }) {
  if (kind === "github") return (/^\d+(?=-|$)/.exec(branch) ?? []).map((number) => `#${number}`);
  if (kind === "linear") return (branch.match(/[a-z][a-z0-9]*-\d+/gi) ?? []).map((id) => id.toUpperCase());
  const words = branch.split("-");
  return words.slice(1).map((_word, index) => words.slice(0, index + 2).join("-"));
}

async function firstIssue(ids, isOnBranch, tracker) {
  for (const id of ids) {
    const issue = await tracker.get(id);
    if (issue && (await isOnBranch(issue))) return issue;
  }
  return null;
}

// inspectCleanup's answer for each linked worktree on an issue's branch, or only a finished issue's with
// `onlyFinished`. The branch's name finds most issues; the tracker's list finds one worked on in a pull request from
// another branch.
export async function listCleanups({ tracker, project, onlyFinished = false, claude = claudeSessions() }) {
  const main = await mainCheckout(project.root, project.on);
  const checkoutList = await checkouts(main);
  const candidates = checkoutList.slice(1).filter(({ branch }) => branch && !MAIN_BRANCHES.includes(branch));
  if (!candidates.length) return [];
  const isOn = (branch) => async (issue) => (await branchesOf(issue, tracker, main)).includes(branch);
  let listed = null;
  const listedIssue = async (branch) => {
    listed ??= tracker.list(undefined, ALL_GROUPS);
    for (const issue of await listed) if (await isOn(branch)(issue)) return issue;
    return null;
  };
  const [sessions, issues] = await Promise.all([
    readSessions(claude, main),
    Promise.all(
      candidates.map(
        async ({ branch }) =>
          (await firstIssue(issueIdsNamedBy(branch, tracker), isOn(branch), tracker)) ?? listedIssue(branch),
      ),
    ),
  ]);
  const onIssues = candidates
    .map((worktree, index) => ({ worktree, issue: issues[index] }))
    .filter(({ issue }) => issue && (!onlyFinished || FINISHED_STATUSES.includes(issue.status)));
  return Promise.all(
    onIssues.map(({ worktree, issue }) => inspectWorktree({ issue, worktree, checkoutList, sessions, main })),
  );
}

// What cleanUp removes for an inspection, a line each: the worktree, the branch, then each session.
export const removalsOf = ({ path, branch, finishedSessions }) => [
  `worktree ${path}`,
  `branch ${branch}`,
  ...finishedSessions.map((session) => `Claude session ${sessionName(session)}`),
];

// Removes what an inspection without problems found: { removed, problems }. The sessions go last, since claude rm
// makes checks of its own on a worktree that's still there, such as for commits no remote has.
export async function cleanUp(inspection, claude = claudeSessions()) {
  const { path, branch, head, main, finishedSessions } = inspection;
  const [worktreeRemoval, branchRemoval, ...sessionRemovals] = removalsOf(inspection);
  const removal = await exec("git", ["worktree", "remove", path], { cwd: main, timeout: REMOVAL_TIMEOUT_MS });
  if (removal.code !== 0) return { removed: [], problems: [`Couldn't remove ${path}: ${lastLine(removal.stderr)}`] };
  const removed = [worktreeRemoval];
  const problems = [];
  const currentHead = (await git(main, "rev-parse", "--verify", `refs/heads/${branch}`)).out;
  if (currentHead !== head) problems.push(`Kept the branch ${branch}, which changed during the cleanup.`);
  else {
    const deletion = await git(main, "branch", "-D", branch);
    if (deletion.ok) removed.push(branchRemoval);
    else problems.push(`Couldn't delete the branch ${branch}: ${lastLine(deletion.err)}`);
  }
  for (const [index, session] of finishedSessions.entries()) {
    try {
      await claude.remove(session.id, main);
      removed.push(sessionRemovals[index]);
    } catch (error) {
      problems.push(`Couldn't remove Claude session ${sessionName(session)}: ${error.message}`);
    }
  }
  return { removed, problems };
}

// Starts the cleanup that waits for the session to be done, outliving this command and the session.
export function startCleanupAfterSession({ issue, main, ownSession }) {
  mkdirSync(dirname(cleanupLog()), { recursive: true });
  const log = openSync(cleanupLog(), "a");
  writeSync(log, `${new Date().toISOString()} ${issue.id} in ${main}: waiting for session ${ownSession.sessionId}\n`);
  const env = { ...process.env };
  delete env.CLAUDE_CODE_SESSION_ID;
  const args = [process.argv[1], "cleanup", issue.id, "--after-session", ownSession.sessionId];
  const waiter = spawn(process.execPath, args, { cwd: main, env, detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  waiter.unref();
  return new Promise((resolve, reject) => waiter.once("spawn", resolve).once("error", reject));
}

// Whether the session became done within the limit. Failing to list the sessions once doesn't end the wait.
export async function waitUntilDone(
  sessionId,
  main,
  { claude = claudeSessions(), wait = sleep, now = Date.now, limit = SESSION_LIMIT_MS } = {},
) {
  const deadline = now() + limit;
  for (;;) {
    const { list = [] } = await readSessions(claude, main);
    if (list.some((session) => session.sessionId === sessionId && session.state === "done")) return true;
    if (now() >= deadline) return false;
    await wait(SESSION_POLL_MS);
  }
}
