// Finds a repository's tracker and its issues for the commands and the TUI, with a Refusal for an answer that isn't
// a failure, such as an issue that doesn't exist or that an unfinished issue blocks.
import { trackerFor } from "../core/trackers/index.js";

// An answer refused rather than failed, whose message is shown as it is.
export class Refusal extends Error {}

export async function trackerOf(project) {
  const tracker = await trackerFor(project);
  if (!tracker) throw new Error("this repository has no tracker; run /issues:config in Claude to choose one");
  return tracker;
}

export async function findIssue(tracker, id) {
  const issue = await tracker.get(id);
  if (!issue) throw new Refusal(`${id}: not found`);
  return issue;
}

// The trackers list only an issue's unfinished blockers, so any blocker left holds the work back.
export async function findIssueToWork(tracker, id) {
  const issue = await findIssue(tracker, id);
  if (issue.blockedBy.length) throw new Refusal(`blocked by ${issue.blockedBy.join(", ")}`);
  if (!issue.branch) throw new Refusal(`${issue.id}: has no branch`);
  return issue;
}

// The Backlog group, which trackers defer, still holds open issues, so they're listed too.
const OPEN_GROUPS_TO_LOAD = new Set(["backlog"]);

export const listOpenIssues = (tracker, scopeId) => tracker.list(scopeId, OPEN_GROUPS_TO_LOAD);
