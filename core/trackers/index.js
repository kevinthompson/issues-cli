// A tracker is where a project's issues live. Every backend returns the same shapes, so a
// caller never needs to know which one it is using.
//
//   tracker.kind                "linear", "github" or "beads"
//   tracker.name                the name to show for it
//   tracker.team                the Linear team's key, for Linear
//   tracker.repo                the GitHub repository, owner/name, for GitHub
//   tracker.writable            whether update can save
//   tracker.prioritized         false when its issues have no priority to show or set
//   tracker.statuses            the STATUSES (issue.js) its issues can be set to
//   tracker.scopes              the issue lists the tracker can show, { id, label, group? }, its default
//                                 first, a project's milestones under it as { milestones }; absent when
//                                 it has only one
//   tracker.list(scopeId)       → Issue[] in that scope, or the default one
//   tracker.deferred(scopeId)   → the groups (issue.js) whose issues list only once they are expanded
//   tracker.recentlyClosed      how many closed issues list at most, for GitHub and Beads, whose Done
//                                 and Canceled can't count every closed issue
//   tracker.get(id)             → Issue, or null
//   tracker.search(words)       → up to 20 Issues in any unfinished status, across the whole Linear team, GitHub
//                                 repository or Beads database, whose title or body contains any of the words, ranked
//                                 as search.js says, their bodies loaded
//   tracker.labels(issue)       → the names of the labels the issue can take, or without one any issue, as
//                                 issue.labels names them, for Linear (the issue's team's, or its own team's) and
//                                 GitHub; Beads has none to choose from
//   tracker.labelParts(issue)   → issue.labelParts for every label in a group that the issue can take, for Linear
//   tracker.update(issue, f)    → saves any of { status, priority, order, title, body, addLabels,
//                                 removeLabels, createLabels, addBlockers, removeBlockers }
//                                 (status: one of STATUSES in issue.js; title: one line of text; body: Markdown;
//                                 a title or body is refused if it changed since `issue` was read, and given both,
//                                 neither is saved when either one changed; a new title leaves the issue on the
//                                 branch it had when that branch exists here or on origin, as kept-branches.js
//                                 says; addLabels and removeLabels: arrays of label names,
//                                 changing only those labels, and refused, changing nothing, when the tracker
//                                 has no label by one of the names; createLabels: true has Beads take any name in
//                                 addLabels, as create does; addBlockers and removeBlockers: arrays of
//                                 issue IDs recorded as blocking the issue or no longer blocking it, changing only
//                                 those relations, and refused, changing nothing, when the tracker has no issue by
//                                 one of the IDs or one to remove doesn't block it)
//   tracker.start(issue)        → marks the issue in progress
//   tracker.create(fields)      → { id, url (null for Beads) } of a new issue in the tracker's default status, made
//                                 from { title, body, labels, assignToMe, blockedBy, scope }: labels by name, as update
//                                 takes them, which Beads takes as given; assignToMe assigns the person, for Linear
//                                 and GitHub; blockedBy, issue IDs recorded as blocking it; scope, the ID of a Linear
//                                 project's or milestone's scope to file it in. Refused, creating nothing, when the
//                                 tracker has no label by one of the names, no issue by one of the IDs or no such
//                                 project or milestone scope
//   tracker.comment(issue, body) → posts the Markdown body as a comment on the issue, as the person
//   tracker.viewerId()         → the person's Linear user ID, for Linear
//
// Issue: { id, title, status, priority (0 none … 4 low), order (a number, or null),
//          labels (names; a Linear label in a group is "group > name"), blockedBy (the IDs of its unfinished
//          blockers), blocks (the IDs of the unfinished issues it blocks; null until tracker.get loads them, like body),
//          branch, url (the issue's web page, for Linear and GitHub issues), created, body (null until loaded: tracker.get loads it),
//          comments ([{ author, avatar (URL or null), created, body }] oldest first, the first 100, for Linear and GitHub issues;
//          null until tracker.get loads them, like body), updated (when the tracker
//          can say), labelColors ({ label: "#rrggbb" }, for Linear issues),
//          labelParts ({ label: { group, value } } for each Linear label in a group),
//          project ({ id, name, color } of the Linear project the issue belongs to, or null; not a label),
//          assignee (a name, for Linear issues),
//          assigneeId (the assignee's user ID, or null, for Linear issues),
//          assigneeAvatar (an image URL, or null, for Linear issues),
//          creator (the name of the person who created the issue, or null when the tracker doesn't say),
//          creatorAvatar (their image URL, or null; Beads has none),
//          sla ({ breachesAt, mediumRiskAt, highRiskAt } ISO times, for Linear issues with an SLA),
//          due (a YYYY-MM-DD date, or null: Linear's due date, or the due date of a GitHub issue's milestone),
//          pullRequests ([{ url, title, repo, number, status, branch, checksFailing }] attached to Linear issues),
//          delegateId (the agent working it, or null, for Linear issues), delegate (its name, or null),
//          delegateAvatar (an image URL, or null, for Linear issues) }
// The Linear backend maps its workflow states onto STATUSES, its priorities onto the same scale, and
// its manual sort order onto order. A Linear issue's branch is its open pull request's in the repository,
// else the one Linear suggests. GitHub issues fill the same fields as Linear's labelColors, assignee,
// assigneeAvatar and pullRequests; github.js says how their statuses and branches are derived. beads.js says how
// Beads issues' statuses and priorities map.

/**
 * @typedef {object} PullRequest
 * @property {string} url
 * @property {string} title
 * @property {string | null} repo
 * @property {number | null} number
 * @property {string} status
 * @property {string | null} branch
 * @property {boolean | null} checksFailing Null when the tracker doesn't know, as Linear never does.
 * @property {string} [fullRepo]
 */

/** @typedef {{ author: string, avatar: string | null, created: string, body: string }} IssueComment */

/**
 * @typedef {object} LabelParts
 * @property {string} group
 * @property {string} value
 */

/** @typedef {{ id: string, name: string, color: string }} IssueProject */

/**
 * @typedef {object} Issue
 * @property {string} id
 * @property {string} title
 * @property {string} status One of STATUSES in issue.js.
 * @property {number} priority 0 none … 4 low.
 * @property {number | null} order
 * @property {string[]} labels
 * @property {string[]} blockedBy
 * @property {string[] | null} [blocks] Null until tracker.get loads them.
 * @property {number} [number]
 * @property {string} [url]
 * @property {string} [linearId]
 * @property {string} [teamId]
 * @property {string[]} [assigneeLogins]
 * @property {string | null} [branch]
 * @property {string} [created]
 * @property {string | null} [completed]
 * @property {string | null} [body] Null until tracker.get loads it.
 * @property {IssueComment[] | null} [comments] Null until tracker.get loads them; absent for Beads.
 * @property {string} [updated]
 * @property {Record<string, string>} [labelColors]
 * @property {Record<string, LabelParts>} [labelParts]
 * @property {IssueProject | null} [project]
 * @property {string} [assignee]
 * @property {string | null} [assigneeId]
 * @property {string | null} [assigneeAvatar]
 * @property {string | null} [creator]
 * @property {string | null} [creatorAvatar]
 * @property {{ breachesAt: string, mediumRiskAt: string | null, highRiskAt: string | null } | null} [sla]
 * @property {string | null} [due]
 * @property {PullRequest[]} [pullRequests]
 * @property {string | null} [delegateId]
 * @property {string | null} [delegate]
 * @property {string | null} [delegateAvatar]
 * @property {boolean} [bodyStale] Set by a client: the list changed since the body loaded.
 */

/**
 * @typedef {object} TrackerScope
 * @property {string} [id]
 * @property {string} [label]
 * @property {string | null} [icon]
 * @property {`#${string}`} [iconColor]
 * @property {string} [group]
 * @property {string} [team]
 * @property {string} [url]
 * @property {string} [subgroup]
 * @property {TrackerScope[]} [milestones]
 */

/**
 * @typedef {object} IssueChanges
 * @property {string} [status]
 * @property {number} [priority]
 * @property {number | null} [order]
 * @property {string} [title]
 * @property {string} [body]
 * @property {string[]} [addLabels]
 * @property {string[]} [removeLabels]
 * @property {boolean} [createLabels]
 * @property {string[]} [addBlockers]
 * @property {string[]} [removeBlockers]
 */

/**
 * @typedef {object} NewIssue
 * @property {string} title
 * @property {string} body
 * @property {string[]} [labels]
 * @property {boolean} [assignToMe]
 * @property {string[]} [blockedBy]
 * @property {string} [scope] A Linear project's or milestone's scope ID.
 */

/** @typedef {{ id: string, url: string | null }} CreatedIssue */

/**
 * @typedef {object} Tracker
 * @property {"linear" | "github" | "beads"} kind
 * @property {string} name
 * @property {string} [team]
 * @property {string} [repo]
 * @property {boolean} writable
 * @property {boolean} [prioritized]
 * @property {string[]} statuses
 * @property {TrackerScope[]} [scopes]
 * @property {number} [recentlyClosed]
 * @property {(scopeId?: string, loads?: Set<string>) => Promise<Issue[]>} list
 * @property {(scopeId?: string) => string[]} [deferred]
 * @property {(id: string) => Promise<Issue | null>} get
 * @property {(words: string[]) => Promise<Issue[]>} search
 * @property {(issue?: Issue) => Promise<string[]>} [labels]
 * @property {(issue: Issue) => Promise<Record<string, LabelParts>>} [labelParts]
 * @property {(issue: Issue, changes: IssueChanges) => Promise<void>} update
 * @property {(issue: Issue) => Promise<void>} start
 * @property {(fields: NewIssue) => Promise<CreatedIssue>} create
 * @property {(issue: Issue, body: string) => Promise<void>} comment
 * @property {() => Promise<string>} [viewerId]
 */

/**
 * The project whose issues are read: its root and, outside a git repository, `on`.
 * @typedef {{ root: string, on?: string }} Project
 */

import { linearTracker } from "./linear.js";
import { githubTracker } from "./github.js";
import { beadsTracker } from "./beads.js";
import { trackerSetting } from "./setting.js";

// The repository's entry in issues.json (setting.js) decides; without one, Linear.
/**
 * @param {Project} project
 * @returns {Promise<Tracker | null>}
 */
export async function trackerFor(project) {
  const setting = await trackerSetting(project);
  if (setting?.tracker === "github") return githubTracker(project, setting);
  if (setting?.tracker === "beads") return beadsTracker(project);
  return linearTracker(project, setting);
}
