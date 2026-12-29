// The repository a folder belongs to and its issues, for the TUI: the same work as the CLI's commands, run in this
// process. The TUI runs for hours while other tools change the settings, so nothing here relies on answers core/
// kept from an earlier call.
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { exec } from "../../core/host.js";
import { forgetLookups } from "../../core/lookups.js";
import { mainCheckout } from "../../core/repository.js";
import { changedStampPath, republishOpenIssue } from "../../core/shared-context.js";
import { linearTeams } from "../../core/trackers/linear.js";
import { BEADS_NOT_INITIALIZED } from "../../core/trackers/problems.js";
import { saveTrackerChoice, startCommand as startCommandSetting, trackerSetting } from "../../core/trackers/setting.js";
import { AUTH_CHECKS, initializeMissingBeads } from "../auth.js";
import { setIssueStatus } from "../change.js";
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

export const listIssues = inProject(async (project) => listOpenIssues(await trackerOf(project)));
export const showIssue = inProject(async (project, id) => findIssue(await trackerOf(project), id));
export const setStatus = inProject(async (project, id, status) => setIssueStatus(await trackerOf(project), id, status));
export const openWorktree = inProject(async (project, id) =>
  openIssueWorktree({ cwd: project.root, tracker: await trackerOf(project), id, output: NO_OUTPUT }),
);
export const startCommand = inProject(startCommandSetting);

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
