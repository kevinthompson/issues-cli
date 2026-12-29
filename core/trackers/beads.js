// Issues in the repository's own Beads database (https://github.com/steveyegge/beads), for repositories whose
// entry in issues.json says { "tracker": "beads" } (setting.js). Every request runs the `bd` CLI in the main
// checkout, so every worktree reads and writes the same database in its `.beads/` folder. Beads keeps that
// database out of git, so no change made here makes a commit.
//
// Beads statuses map onto STATUSES (issue.js):
//   open → todo, in_progress → in-progress, blocked → todo (its blockers in blockedBy), deferred → backlog,
//   in_review → in-review, closed → done
// and setting backlog, todo, in-progress and done sets deferred, open, in_progress and closed.
// `in_review` isn't built into Beads: only a database whose `bd config set status.custom` names it lists its
// issues and offers In review, which is then set as in_review.
// Beads priorities P0–P4 map onto the priority scale (issue.js) as P0 → Urgent (1), P1 → High (2), P2 → Medium (3),
// P3 → Low (4) and P4 → None (0). An issue blocks another through a `blocks` dependency, which `bd dep` adds and
// removes.
// A database with epics that aren't closed offers them as scopes after the default one, which lists every issue:
// an epic's scope lists only its own children, not theirs.
import { exec, readTextFile } from "../host.js";
import { mainCheckout } from "../repository.js";
import { cachedLookup } from "../lookups.js";
import { bdMissing, bdFailed, beadsNotInitialized } from "./problems.js";
import { keepBranch, keptBranches } from "./kept-branches.js";
import { refuseUnknownLabels } from "./labels.js";
import { bestMatches, searchedWords } from "./search.js";
import { refuseStaleEdit } from "./stale-edit.js";

/** @typedef {import("./index.js").Issue} Issue */
/** @typedef {import("./index.js").Tracker} Tracker */
/** @typedef {import("./index.js").IssueChanges} IssueChanges */
/** @typedef {import("./index.js").Project} Project */

/**
 * @typedef {object} BeadsDependency
 * @property {string} id
 * @property {string} [dependency_type]
 * @property {string} [status]
 */

/**
 * A record `bd list` or `bd show` prints as JSON.
 * @typedef {object} BeadsRecord
 * @property {string} id
 * @property {string} title
 * @property {string} status
 * @property {number} priority
 * @property {string[]} [labels]
 * @property {string} created_at
 * @property {string} [created_by]
 * @property {string} updated_at
 * @property {string | null} [closed_at]
 * @property {string | null} [description]
 * @property {string | null} [due_at]
 * @property {BeadsDependency[]} [dependencies]
 */

/** @type {() => null} */
const noResult = () => null;

const RECENTLY_CLOSED = 20;
const BRANCH_SLUG_LENGTH = 50;
const UNFINISHED_STATUSES = "open,in_progress,blocked,deferred";
const BD_INIT_TIMEOUT_MS = 120_000;
const ALL_ISSUES_SCOPE = { id: "all", label: "All issues" };
const EPIC_SCOPE_PREFIX = "epic:";

/** @type {Record<string, string>} */
const STATUS_FROM_BEADS = {
  open: "todo",
  in_progress: "in-progress",
  blocked: "todo",
  deferred: "backlog",
  in_review: "in-review",
  closed: "done",
};
/** @type {Record<string, string>} */
const STATUS_TO_BEADS = { backlog: "deferred", todo: "open", "in-progress": "in_progress", done: "closed" };
const REVIEW_STATUS = "in_review";
const PRIORITY_FROM_BEADS = [1, 2, 3, 4, 0];
const PRIORITY_TO_BEADS = [4, 0, 1, 2, 3];

// The issue's ID, then its title as a slug, as github.js names a GitHub issue's branch.
/** @param {{ id: string, title: string }} issue */
function suggestedBranch({ id, title }) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, BRANCH_SLUG_LENGTH)
    .replace(/^-+|-+$/g, "");
  return slug ? `${id}-${slug}` : id;
}

/** @param {BeadsDependency[]} [dependencies] */
const openBlockers = (dependencies = []) =>
  dependencies
    .filter((dependency) => dependency.dependency_type === "blocks" && dependency.status !== "closed")
    .map((dependency) => dependency.id);

// A record from `bd show` carries its body, and tracker.get adds the issues it blocks; one from `bd list` leaves
// both null until tracker.get loads them.
/**
 * @param {BeadsRecord} record
 * @param {string[]} blockedBy
 * @param {Map<string, string>} kept The branches kept-branches.js recorded.
 * @param {{ detailed?: boolean, blocks?: string[] | null }} [options]
 * @returns {Issue}
 */
function toIssue(record, blockedBy, kept, { detailed = false, blocks = null } = {}) {
  return {
    id: record.id,
    title: record.title,
    status: STATUS_FROM_BEADS[record.status] ?? record.status,
    priority: PRIORITY_FROM_BEADS[record.priority] ?? 0,
    order: null,
    labels: record.labels ?? [],
    blockedBy,
    blocks,
    branch: kept.get(record.id) ?? suggestedBranch(record),
    created: record.created_at,
    creator: record.created_by || null,
    creatorAvatar: null,
    updated: record.updated_at,
    completed: record.closed_at ?? null,
    body: detailed ? (record.description ?? "").trim() : null,
    due: record.due_at?.slice(0, 10) ?? null,
  };
}

// Whether the database's custom statuses, `bd config get status.custom`, name in_review. Each entry is a name,
// optionally followed by a colon and its category, such as "in_review:frozen"; the entries are separated by commas.
/** @param {(args: string[]) => Promise<any>} bd */
async function hasReviewStatus(bd) {
  const config = await bd(["config", "get", "status.custom"]).catch(noResult);
  /** @type {string} */
  const value = typeof config?.value === "string" ? config.value : "";
  return value.split(",").some((entry) => entry.split(":")[0].trim() === REVIEW_STATUS);
}

// Runs `bd` in the main checkout `root`, resolving with its parsed JSON output.
/** @param {string} root */
// --json goes before a `--`, after which bd reads every argument as text, even one starting with a dash.
const bdIn = (root) => async (/** @type {string[]} */ args) => {
  const textStart = args.includes("--") ? args.indexOf("--") : args.length;
  const withJson = [...args.slice(0, textStart), "--json", ...args.slice(textStart)];
  const result = await exec("bd", withJson, { cwd: root }).catch(noResult);
  if (!result || result.code === 127) throw await bdMissing();
  if (result.code !== 0) throw bdFailed(result.stderr.trim().split("\n").pop() || `bd ${args[0]} failed`);
  return JSON.parse(result.stdout || "null");
};

// Whether each main checkout can run `bd`, checked once while the process runs and again after the lookups are forgotten.
const cachedInstalls = cachedLookup();
/** @param {string} root */
export const checkBeadsInstalled = (root) =>
  cachedInstalls(root, async () => {
    const result = await exec("bd", ["version"], { cwd: root }).catch(noResult);
    if (!result || result.code === 127) throw await bdMissing();
  });

// Throws bdMissing when the main checkout `root` can't run `bd`, and beadsNotInitialized when it has no database.
/** @param {string} root */
export async function checkBeads(root) {
  await checkBeadsInstalled(root);
  await checkBeadsDatabase(root);
}

/** @param {string} root */
export async function checkBeadsDatabase(root) {
  const metadata = await readTextFile(`${root}/.beads/metadata.json`).catch(noResult);
  if (metadata === null) throw beadsNotInitialized();
}

/**
 * The issue prefix a new database takes from its folder's name: the initials of its words, or a single word whole,
 * in lower case. Null, leaving `bd init` its own default, when the name has no letters or digits.
 * @param {string} folderName
 * @returns {string | null}
 */
export function beadsPrefix(folderName) {
  const words = folderName
    .toLowerCase()
    .split(/[-_. ]+/)
    .map((word) => word.replace(/[^a-z0-9]/g, ""))
    .filter(Boolean);
  if (words.length === 0) return null;
  return words.length === 1 ? words[0] : words.map((word) => word[0]).join("");
}

// Makes a Beads database in the main checkout `root`, named with beadsPrefix and kept out of git through
// .git/info/exclude, without the agent instructions or git hooks `bd init` adds by default.
/** @param {string} root */
export async function initializeBeads(root) {
  const prefix = beadsPrefix(root.split("/").filter(Boolean).pop() ?? "");
  const args = ["init", "--non-interactive", "--quiet", "--skip-agents", "--skip-hooks", "--setup-exclude"];
  if (prefix) args.push("--prefix", prefix);
  const result = await exec("bd", args, { cwd: root, timeout: BD_INIT_TIMEOUT_MS }).catch(noResult);
  if (!result || result.code === 127) throw await bdMissing();
  if (result.code !== 0) throw bdFailed(result.stderr.trim().split("\n").pop() || "bd init failed");
}

/**
 * @param {Project} project
 * @returns {Promise<Tracker | null>}
 */
export async function beadsTracker({ root: projectRoot, on }) {
  if (on != null) return null;
  const root = await mainCheckout(projectRoot, on);
  await checkBeads(root);
  const bd = bdIn(root);
  const reviewable = await hasReviewStatus(bd);
  /** @type {Record<string, string>} */
  const toBeads = reviewable ? { ...STATUS_TO_BEADS, "in-review": REVIEW_STATUS } : STATUS_TO_BEADS;
  const unfinished = reviewable ? `${UNFINISHED_STATUSES},${REVIEW_STATUS}` : UNFINISHED_STATUSES;
  /** @type {BeadsRecord[]} */
  const epics = (await bd(["list", "--type", "epic", "--status", unfinished, "--limit", "0"])) ?? [];
  const scopes = epics.length
    ? [ALL_ISSUES_SCOPE, ...epics.map((epic) => ({ id: `${EPIC_SCOPE_PREFIX}${epic.id}`, label: epic.title }))]
    : undefined;

  // Each unfinished issue an open issue blocks, with the IDs of those blockers. `bd show` would read them too, but
  // it records the issue it shows in `.beads/last-touched`, which database-watch.js takes as a change, so a list
  // read that way would refresh itself in a loop.
  /** @returns {Promise<Map<string, string[]>>} */
  async function openBlockersById() {
    /** @type {{ id: string, blocked_by?: string[] }[]} */
    const blocked = (await bd(["blocked"])) ?? [];
    return new Map(blocked.map((issue) => [issue.id, issue.blocked_by ?? []]));
  }

  // The issue's `blocks` dependencies in one direction, finished ones included: "down" for the issues blocking it,
  // "up" for those it blocks. `bd show` leaves out the issues it blocks.
  /**
   * @param {string} id
   * @param {"down" | "up"} direction
   * @returns {Promise<BeadsDependency[]>}
   */
  const blockingDependencies = async (id, direction) =>
    (await bd(["dep", "list", id, `--direction=${direction}`, "--type", "blocks"])) ?? [];

  /** @param {string} id */
  async function get(id) {
    /** @type {BeadsRecord[]} */
    const details = (await bd(["show", String(id)]).catch(() => /** @type {BeadsRecord[]} */ ([]))) ?? [];
    const [detail] = details;
    if (!detail) return null;
    const blocked = await blockingDependencies(detail.id, "up");
    const blocks = blocked.filter((dependency) => dependency.status !== "closed").map((dependency) => dependency.id);
    return toIssue(detail, openBlockers(detail.dependencies), await keptBranches(root), { detailed: true, blocks });
  }

  // Every ID is checked before anything changes: each must name an issue, and each to remove must block this one.
  /**
   * @param {Issue} issue
   * @param {string[]} addBlockers
   * @param {string[]} removeBlockers
   */
  async function changeBlockers(issue, addBlockers, removeBlockers) {
    const ids = [...addBlockers, ...removeBlockers];
    const found = await Promise.all(ids.map(get));
    const unknown = ids.filter((_, index) => !found[index]);
    if (unknown.length) throw new Error(`Beads has no issue ${unknown.join(", ")}`);
    const added = found.slice(0, addBlockers.length),
      removed = found.slice(addBlockers.length);
    const blockerIds = (await blockingDependencies(issue.id, "down")).map((dependency) => dependency.id);
    const notBlocking = removed.filter((blocker) => !blockerIds.includes(blocker.id)).map((blocker) => blocker.id);
    if (notBlocking.length) throw new Error(`${issue.id} isn't blocked by ${notBlocking.join(", ")}`);
    for (const blocker of added) await bd(["dep", "add", issue.id, blocker.id]);
    for (const blocker of removed) await bd(["dep", "remove", issue.id, blocker.id]);
  }

  // Beads keeps no list of labels apart from its issues', and `bd label add` takes any name, so the labels on
  // some issue are the ones it has. createLabels accepts others to add.
  /**
   * @param {Issue} issue
   * @param {string[]} addLabels
   * @param {string[]} removeLabels
   * @param {boolean} createLabels
   */
  async function changeLabels(issue, addLabels, removeLabels, createLabels) {
    /** @type {{ label: string }[]} */
    const entries = (await bd(["label", "list-all"])) ?? [];
    const known = entries.map((entry) => entry.label);
    refuseUnknownLabels(createLabels ? removeLabels : [...addLabels, ...removeLabels], known, "Beads");
    for (const label of addLabels) await bd(["label", "add", issue.id, label]);
    for (const label of removeLabels) await bd(["label", "remove", issue.id, label]);
  }

  // Labels are added one at a time, since `bd create --labels` would split a name holding a comma. Beads has no
  // assignees, so assignToMe has nothing to set.
  /**
   * @param {import("./index.js").NewIssue} fields
   * @returns {Promise<import("./index.js").CreatedIssue>}
   */
  async function create({ title, body, labels = [], blockedBy = [], scope }) {
    if (scope !== undefined) throw new Error(`Beads files issues in no scope, so not in ${scope}`);
    const blockers = await Promise.all(blockedBy.map(get));
    const unknownBlockers = blockedBy.filter((_, index) => !blockers[index]);
    if (unknownBlockers.length) throw new Error(`Beads has no issue ${unknownBlockers.join(", ")}`);
    /** @type {BeadsRecord} */
    const created = await bd(["create", `--title=${title}`, `--description=${body}`]);
    for (const label of labels) await bd(["label", "add", created.id, label]);
    for (const blocker of blockers) await bd(["dep", "add", created.id, blocker.id]);
    return { id: created.id, url: null };
  }

  return {
    kind: "beads",
    name: "Beads",
    writable: true,
    prioritized: true,
    statuses: reviewable ? ["backlog", "todo", "in-progress", "in-review", "done"] : Object.keys(STATUS_TO_BEADS),
    scopes,
    // Every issue in the scope that isn't closed, and once Done is expanded, the most recently closed ones. An
    // unknown scope, such as an epic closed since, lists the default.
    async list(scopeId, loads = new Set()) {
      const epic = scopes?.find((scope) => scope.id === scopeId && scope !== ALL_ISSUES_SCOPE);
      const parent = epic ? ["--parent", epic.id.slice(EPIC_SCOPE_PREFIX.length)] : [];
      const [unfinishedRecords, closedRecords, blockers, kept] = await Promise.all([
        bd(["list", "--status", unfinished, ...parent, "--limit", "0"]),
        loads.has("done")
          ? bd(["list", "--status", "closed", ...parent, "--sort", "closed", "--limit", String(RECENTLY_CLOSED)])
          : [],
        openBlockersById(),
        keptBranches(root),
      ]);
      /** @type {BeadsRecord[]} */
      const records = [...(unfinishedRecords ?? []), ...(closedRecords ?? [])];
      return records.map((record) => toIssue(record, blockers.get(record.id) ?? [], kept));
    },
    deferred: () => ["done"],
    recentlyClosed: RECENTLY_CLOSED,
    get,
    // `bd list` prints each issue's description, which `bd search` only filters on one substring at a time.
    async search(words) {
      const wanted = searchedWords(words);
      if (!wanted.length) return [];
      const [records, blockers, kept] = await Promise.all([
        bd(["list", "--status", unfinished, "--limit", "0"]),
        openBlockersById(),
        keptBranches(root),
      ]);
      /** @type {BeadsRecord[]} */
      const unfinishedRecords = records ?? [];
      return bestMatches(
        unfinishedRecords.map((record) => toIssue(record, blockers.get(record.id) ?? [], kept, { detailed: true })),
        wanted,
      );
    },
    // A new title or body only saves over the one `issue` was read with, so edits made with `bd` meanwhile are never
    // overwritten. Order has nowhere to go.
    async update(
      issue,
      {
        status,
        priority,
        title,
        body,
        addLabels = [],
        removeLabels = [],
        createLabels = false,
        addBlockers = [],
        removeBlockers = [],
      },
    ) {
      if (status !== undefined && !toBeads[status]) throw new Error(`Beads issues can't be set to ${status}`);
      if (addLabels.length || removeLabels.length) await changeLabels(issue, addLabels, removeLabels, createLabels);
      if (addBlockers.length || removeBlockers.length) await changeBlockers(issue, addBlockers, removeBlockers);
      if (title !== undefined || body !== undefined) {
        const current = await get(issue.id);
        refuseStaleEdit(issue, current, { title, body }, "in Beads");
        if (title !== undefined) await keepBranch(root, issue.id, suggestedBranch(current));
      }
      const args = [
        ...(status !== undefined ? ["--status", toBeads[status]] : []),
        ...(priority !== undefined ? ["--priority", String(PRIORITY_TO_BEADS[priority])] : []),
        ...(title !== undefined ? [`--title=${title}`] : []),
        ...(body !== undefined ? [`--description=${body}`] : []),
      ];
      if (args.length) await bd(["update", issue.id, ...args]);
    },
    async start(issue) {
      await bd(["update", issue.id, "--status", "in_progress"]);
    },
    create,
    async comment(issue, body) {
      await bd(["comments", "add", issue.id, "--", body]);
    },
  };
}
