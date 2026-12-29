// The groups the TUI's list shows: core's, without empty ones or finished issues.
import { groupIssues } from "../../core/issue.js";

const FINISHED_GROUPS = ["done", "canceled"];

export const openGroups = (issues) =>
  groupIssues(issues).filter((group) => group.issues.length && !FINISHED_GROUPS.includes(group.id));
