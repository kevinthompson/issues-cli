// Changes an issue through its tracker for `issues status`, `issues start`, `issues edit`, `issues check`,
// `issues label`, `issues blockers`, `issues priority`, `issues title` and `issues comment`, or creates one for
// `issues create`, or saves the title, body and labels edited in the TUI, then announces the change, so a change made from a
// Claude session shows at once without the hook that watches gh, bd and Linear's MCP calls. Each throws a
// ChangeRefusal, having changed nothing, for a read-only tracker, an unknown issue, a status the tracker can't set, a
// priority on a tracker without them, a title that is blank or has a line break, a body that changed since its caller
// read it or an unchecked item number the body doesn't have; the tracker itself refuses an unknown label or blocker.
import { createHash } from "node:crypto";
import { touchChangedStamp } from "../core/shared-context.js";
import { refuseStaleEdit } from "../core/trackers/stale-edit.js";

export class ChangeRefusal extends Error {}

// An unchecked item number, given to checkIssueItems to leave unchecked, that the body has no item for.
export class MissingItemRefusal extends ChangeRefusal {}

const UNCHANGED = Symbol("unchanged");

async function changeIssue(tracker, id, change) {
  if (!tracker.writable) throw new ChangeRefusal(`${tracker.name} issues can't be changed here`);
  const issue = await tracker.get(id);
  if (!issue) throw new ChangeRefusal(`${id}: not found`);
  if ((await change(issue)) !== UNCHANGED) await touchChangedStamp();
  return issue;
}

export async function setIssueStatus(tracker, id, status) {
  if (tracker.statuses && !tracker.statuses.includes(status)) {
    throw new ChangeRefusal(
      `${tracker.name} issues can't be set to ${status}; they can be set to ${tracker.statuses.join(", ")}`,
    );
  }
  return changeIssue(tracker, id, (issue) => tracker.update(issue, { status }));
}

export const startIssue = (tracker, id) => changeIssue(tracker, id, (issue) => tracker.start(issue));

// What `issues show --json` prints as bodyHash, so `issues edit` can tell whether the body it saves over is the
// one its caller read.
export const bodyHash = (body) =>
  createHash("sha256")
    .update(body ?? "")
    .digest("hex");

// Only a body whose hash is readBodyHash is the one the caller read, so only then is the issue handed to
// tracker.update; its own guard then refuses a change made after this check.
export function editIssueBody(tracker, id, { body, readBodyHash }) {
  return changeIssue(tracker, id, async (issue) => {
    if (bodyHash(issue.body) !== readBodyHash)
      throw new ChangeRefusal(`${issue.id}: the body changed since it was read; read it again with issues show --json`);
    await tracker.update(issue, { body });
  });
}

const UNCHECKED_ITEM = /^([ \t]*[-*+][ \t]+)\[ \]([ \t].*|)$/gm;

// Checks every unchecked task-list item in the body but those numbered in keepUnchecked, counting unchecked items
// from 1 in body order, and returns the texts of the items checked and of those left. A body with nothing to check
// is left unsaved.
export async function checkIssueItems(tracker, id, { keepUnchecked = [] } = {}) {
  const items = { checked: [], left: [] };
  const issue = await changeIssue(tracker, id, async (issue) => {
    const body = issue.body ?? "";
    const uncheckedCount = body.match(UNCHECKED_ITEM)?.length ?? 0;
    const missing = keepUnchecked.find((number) => number > uncheckedCount);
    if (missing)
      throw new MissingItemRefusal(`${issue.id} has ${uncheckedCount} unchecked items, so none is number ${missing}`);
    let number = 0;
    const checkedBody = body.replace(UNCHECKED_ITEM, (item, marker, text) => {
      const keep = keepUnchecked.includes(++number);
      items[keep ? "left" : "checked"].push(text.trim());
      return keep ? item : `${marker}[x]${text}`;
    });
    if (!items.checked.length) return UNCHANGED;
    await tracker.update(issue, { body: checkedBody });
  });
  return { issue, ...items };
}

export const changeIssueLabels = (tracker, id, { addLabels, removeLabels }) =>
  changeIssue(tracker, id, (issue) => tracker.update(issue, { addLabels, removeLabels }));

// Saves the labels a person turned on and off, leaving out those that someone else has added or removed meanwhile.
export const saveIssueLabels = (tracker, id, { addLabels, removeLabels, createLabels }) =>
  changeIssue(tracker, id, async (issue) => {
    const added = addLabels.filter((name) => !issue.labels.includes(name));
    const removed = removeLabels.filter((name) => issue.labels.includes(name));
    if (!added.length && !removed.length) return UNCHANGED;
    await tracker.update(issue, { addLabels: added, removeLabels: removed, createLabels });
  });

export const changeIssueBlockers = (tracker, id, { addBlockers, removeBlockers }) =>
  changeIssue(tracker, id, (issue) => tracker.update(issue, { addBlockers, removeBlockers }));

// priority: on the shared scale, 0 none … 4 low (PRIORITIES in issue.js).
export async function setIssuePriority(tracker, id, priority) {
  if (tracker.prioritized === false) throw new ChangeRefusal(`${tracker.name} issues have no priority`);
  return changeIssue(tracker, id, (issue) => tracker.update(issue, { priority }));
}

const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;

function refuseInvalidTitle(title) {
  if (!title.trim()) throw new ChangeRefusal("the title is empty");
  if (LINE_BREAK.test(title)) throw new ChangeRefusal("the title has a line break");
}

export async function setIssueTitle(tracker, id, title) {
  refuseInvalidTitle(title);
  return changeIssue(tracker, id, (issue) => tracker.update(issue, { title }));
}

// Saves an edited `title`, `body` or both. `readIssue` is the issue as it was before the person began editing, and a
// change to either since then is refused, even to the one that isn't being saved.
export async function editIssueText(tracker, readIssue, edits) {
  if (edits.title !== undefined) refuseInvalidTitle(edits.title);
  return changeIssue(tracker, readIssue.id, async (issue) => {
    refuseStaleEdit(readIssue, issue, { title: issue.title, body: issue.body }, `in ${tracker.name}`);
    await tracker.update(readIssue, edits);
  });
}

export const commentOnIssue = (tracker, id, body) => changeIssue(tracker, id, (issue) => tracker.comment(issue, body));

export async function createIssue(tracker, fields) {
  if (!tracker.writable) throw new ChangeRefusal(`${tracker.name} issues can't be created here`);
  const created = await tracker.create(fields);
  await touchChangedStamp();
  return created;
}
