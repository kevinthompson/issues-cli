// The groups the TUI's list shows: core's, without empty ones or finished issues, then the leftovers, which are the
// finished issues that still have a worktree.
import { groupIssues } from "../../core/issue.js";

const FINISHED_GROUPS = ["done", "canceled"];

export const openGroups = (issues) =>
  groupIssues(issues).filter((group) => group.issues.length && !FINISHED_GROUPS.includes(group.id));

// An issue reopened since the leftovers were last checked is only an open one.
export function shownLeftovers({ issues, leftovers }) {
  const openIds = new Set(openGroups(issues ?? []).flatMap((group) => group.issues.map(({ id }) => id)));
  return leftovers.filter(({ issue }) => !openIds.has(issue.id));
}

export function listedGroups({ issues, leftovers }) {
  const leftoverIssues = shownLeftovers({ issues, leftovers }).map(({ issue }) => issue);
  const leftoverGroup = { id: "leftovers", label: "Finished, with a worktree", issues: leftoverIssues };
  return [...openGroups(issues ?? []), ...(leftoverIssues.length ? [leftoverGroup] : [])];
}
