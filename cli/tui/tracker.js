// The repository a folder belongs to and its issues, for the TUI: the same work as the CLI's commands, run in this
// process. The TUI runs for hours while other tools change the settings, so nothing here relies on answers core/
// kept from an earlier call.
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { exec } from "../../core/host.js";
import { forgetLookups } from "../../core/lookups.js";
import { mainCheckout } from "../../core/repository.js";
import { changedStampPath, republishOpenIssue } from "../../core/shared-context.js";
import { linearTeams } from "../../core/trackers/linear.js";
import { BEADS_NOT_INITIALIZED } from "../../core/trackers/problems.js";
import { saveTrackerChoice, startCommand as startCommandSetting, trackerSetting } from "../../core/trackers/setting.js";
import { AUTH_CHECKS, initializeMissingBeads } from "../auth.js";
import { editIssueText, saveIssueLabels, setIssuePriority, setIssueStatus } from "../change.js";
import { claudeSessions } from "../claude-sessions.js";
import { cleanUp, inspectCleanup, listCleanups, removalsOf } from "../cleanup.js";
import { findIssue, listOpenIssues, trackerOf } from "../issue-lookup.js";
import { NO_OUTPUT, openIssueWorktree } from "../worktree.js";

const PUBLISHED_AS = "the issues TUI";

export async function repositoryAt(folder) {
  const args = ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"];
  const result = await exec("git", args, { cwd: folder }).catch(() => null);
  if (result?.code !== 0) return null;
  const [root, commonFolder] = result.stdout.trim().split("\n");
  const name = basename(commonFolder) === ".git" ? basename(dirname(commonFolder)) : basename(commonFolder);
  return { root, commonFolder, name };
}

// The error's message is one line; its `details` are the rest, such as how to fix the problem.
function shownError(error) {
  const [message, ...rest] = error.message.split("\n").filter((line) => line.trim());
  return Object.assign(new Error(message, { cause: error }), {
    details: [...rest, error.fix].filter(Boolean).join("\n"),
    needsDatabase: error.code === BEADS_NOT_INITIALIZED,
  });
}

const inProject =
  (task) =>
  async (root, ...args) => {
    forgetLookups();
    try {
      return await task({ root, on: null }, ...args);
    } catch (error) {
      throw shownError(error);
    }
  };

export const trackerKind = inProject(async (project) => (await trackerSetting(project))?.tracker ?? null);
// Says whether the tracker's issues have priorities too, since finding the tracker again to ask it is slow.
export const listIssues = inProject(async (project) => {
  const tracker = await trackerOf(project);
  return { issues: await listOpenIssues(tracker), prioritized: tracker.prioritized !== false };
});
export const showIssue = inProject(async (project, id) => findIssue(await trackerOf(project), id));
export const setStatus = inProject(async (project, id, status) => setIssueStatus(await trackerOf(project), id, status));
export const setPriority = inProject(async (project, id, priority) =>
  setIssuePriority(await trackerOf(project), id, priority),
);
// The issue's labels, the names of those it can take, or null when the tracker has no list of them, and the group of
// each label in one, by name.
export const listLabels = inProject(async (project, id) => {
  const tracker = await trackerOf(project);
  const issue = await findIssue(tracker, id);
  const [names = null, labelParts = {}] = await Promise.all([tracker.labels?.(issue), tracker.labelParts?.(issue)]);
  const groups = Object.entries(labelParts).map(([name, { group }]) => [name, group]);
  return { issueLabels: issue.labels, names, groups: Object.fromEntries(groups) };
});
export const setLabels = inProject(async (project, id, changes) =>
  saveIssueLabels(await trackerOf(project), id, changes),
);
// Saves the title, the body or both over `issue`, unless it changed since it was read.
export const saveText = inProject(async (project, issue, edits) =>
  editIssueText(await trackerOf(project), issue, edits),
);
export const openWorktree = inProject(async (project, id) =>
  openIssueWorktree({ cwd: project.root, tracker: await trackerOf(project), id, output: NO_OUTPUT }),
);
export const startCommand = inProject(startCommandSetting);

const claude = claudeSessions();

// A finished issue's worktree, as the panel shows it. `issues cleanup` can wait for the session it runs in to end,
// but the TUI would have to close first.
function leftoverOf(inspection) {
  const { issue, path, main, ownSession } = inspection;
  const ownProblems = ownSession ? ["The Claude session this TUI runs in is using the worktree."] : [];
  const problems = [...inspection.problems, ...ownProblems];
  return { issue, path, main, problems, removals: path ? removalsOf(inspection) : [] };
}

async function inspectIssue(project, id) {
  const tracker = await trackerOf(project);
  return inspectCleanup({ issue: await findIssue(tracker, id), tracker, project, claude });
}

export const listLeftovers = inProject(async (project) => {
  const cleanups = await listCleanups({ tracker: await trackerOf(project), project, onlyFinished: true, claude });
  const firstByIssue = new Map(cleanups.toReversed().map((inspection) => [inspection.issue.id, inspection]));
  return cleanups.filter((inspection) => firstByIssue.get(inspection.issue.id) === inspection).map(leftoverOf);
});

export const inspectLeftover = inProject(async (project, id) => leftoverOf(await inspectIssue(project, id)));

// Removes the `confirmedRemovals` the person agreed to, or nothing when a check fails or they're no longer what a
// cleanup would remove: { removed, problems }.
export const cleanUpLeftover = inProject(async (project, id, confirmedRemovals) => {
  const inspection = await inspectIssue(project, id);
  const { problems, removals } = leftoverOf(inspection);
  if (problems.length) return { removed: [], problems };
  if (!isDeepStrictEqual(removals, confirmedRemovals))
    return { removed: [], problems: ["What a cleanup would remove has changed since you were asked."] };
  return cleanUp(inspection, claude);
});

export const hasTracker = inProject(async (project) => (await trackerSetting(project)) !== null);
export const listTeams = inProject(() => linearTeams());
export const createBeadsDatabase = inProject(initializeMissingBeads);
export const saveTracker = inProject(async ({ root, on }, kind, team) =>
  saveTrackerChoice(await mainCheckout(root, on), { tracker: kind, team }),
);

// The host of a remote's address, as in `https://host/path`, `ssh://user@host:22/path` or `user@host:path`.
const GITHUB_REMOTE = /^(?:[a-z+]+:\/\/(?:[^/@]+@)?(?:www\.|ssh\.)?github\.com(?::\d+)?\/|(?:[^/@:]+@)?github\.com:)/i;

// The GitHub check covers only the login, and a wrong origin would show only once the tracker is saved.
async function checkOriginIsOnGitHub({ root }) {
  const origin = await exec("git", ["remote", "get-url", "origin"], { cwd: root });
  if (origin.code === 0 && GITHUB_REMOTE.test(origin.stdout)) return;
  throw Object.assign(new Error("This repository's origin isn't on GitHub"), {
    fix: "Add the repository's GitHub copy as the `origin` remote, then choose GitHub Issues again.",
  });
}

export const checkTracker = inProject(async (project, kind) => {
  if (kind === "github") await checkOriginIsOnGitHub(project);
  await AUTH_CHECKS[kind](() => project);
});

// Publishes { root, issue }, or that no issue is open when given null.
export const publishOpenIssue = (openIssue) =>
  republishOpenIssue(openIssue?.root ?? null, openIssue?.issue ?? null, PUBLISHED_AS);

export const lastChange = () =>
  stat(changedStampPath()).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0,
  );
