// The guard on saving an issue's title and body, which would otherwise overwrite someone else's edit.

/** @import { Issue, IssueChanges } from "./index.js" */

// Throws when the issue is gone, or when the title or body about to be saved changed in the tracker since `issue` was
// read; `current` is the issue as it is now.
/**
 * @param {Issue} issue
 * @param {Issue | null} current
 * @param {Pick<IssueChanges, "title" | "body">} edit
 * @param {string} place Where it changed, such as "on GitHub".
 */
export function refuseStaleEdit(issue, current, { title, body }, place) {
  if (!current) throw new Error(`${issue.id} no longer exists`);
  if ((title !== undefined && current.title !== issue.title) || (body !== undefined && current.body !== issue.body))
    throw new Error(`${issue.id} changed ${place} while you were editing it`);
}
