// Issues in a GitHub repository, for repositories whose entry in issues.json says { "tracker": "github" } (setting.js),
// with an optional "repo": "owner/name" in place of origin's. Every request goes through the GitHub CLI, so
// `gh auth login` is the only credential.
//
// GitHub issues are only open or closed, so their status is derived: closed as completed is done, closed
// any other way is canceled; an open issue with a linked pull request (one that closes it) is in review,
// an assigned one is in progress, and the rest are todo. Labels never carry a status. GitHub has no priority
// or backlog; blockers come from its issue dependencies, which its REST API adds and removes.
import { exec } from "../host.js";
import { mainCheckout } from "../repository.js";
import { ghMissing, ghLoggedOut, ghFailed } from "./problems.js";
import { keepBranch, keptBranches } from "./kept-branches.js";
import { refuseUnknownLabels } from "./labels.js";
import { bestMatches, searchedWords } from "./search.js";
import { refuseStaleEdit } from "./stale-edit.js";

/** @typedef {import("./index.js").Issue} Issue */
/** @typedef {import("./index.js").Tracker} Tracker */
/** @typedef {import("./index.js").Project} Project */
/** @typedef {import("./index.js").PullRequest} PullRequest */
/** @typedef {import("./setting.js").Setting} Setting */

/**
 * @typedef {object} GitHubPullRequestNode
 * @property {number} number
 * @property {string} title
 * @property {string} url
 * @property {string} state
 * @property {boolean} isDraft
 * @property {string} headRefName
 * @property {{ nameWithOwner: string }} repository
 * @property {{ nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }} [commits]
 */

/** @typedef {{ number: number, state: string, repository: { nameWithOwner: string } }} RelatedIssueNode */

/**
 * An issue as the GraphQL queries below return it; `body`, `comments` and `blocking` only come with ISSUE.
 * @typedef {object} GitHubIssueNode
 * @property {number} number
 * @property {string} title
 * @property {string} url
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} closedAt
 * @property {string} state
 * @property {string | null} stateReason
 * @property {{ dueOn: string | null } | null} milestone
 * @property {{ nodes: { name: string, color: string }[] }} labels
 * @property {{ login: string, name?: string | null, avatarUrl: string } | null} author Null for a deleted account.
 * @property {{ nodes: { login: string, name: string | null, avatarUrl: string }[] }} assignees
 * @property {{ nodes: RelatedIssueNode[] }} blockedBy
 * @property {{ nodes: RelatedIssueNode[] }} [blocking]
 * @property {{ nodes: GitHubPullRequestNode[] }} closedByPullRequestsReferences
 * @property {string | null} [body]
 * @property {{ nodes: { author: { login: string, avatarUrl: string } | null, createdAt: string, body: string }[] }} [comments]
 */

/** @typedef {(args: string[]) => Promise<string>} Gh */

/** @type {() => null} */
const noResult = () => null;

const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const RECENTLY_CLOSED = 20;
const BLOCKERS = 20;
const BRANCH_SLUG_LENGTH = 50;
const MAX_LABELS = 200;
const COMMENTS = 100;

const RELATED_ISSUE_FIELDS = "number state repository { nameWithOwner }";
const ISSUE_FIELDS = `number title url createdAt updatedAt closedAt state stateReason milestone { dueOn }
  labels(first: 20) { nodes { name color } }
  author { login avatarUrl ... on User { name } }
  assignees(first: 10) { nodes { login name avatarUrl } }
  blockedBy(first: ${BLOCKERS}) { nodes { ${RELATED_ISSUE_FIELDS} } }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
    nodes { number title url state isDraft headRefName repository { nameWithOwner }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }`;
/**
 * @param {string} state
 * @param {string} orderBy
 * @param {string} [extraFields]
 */
const ISSUES = (
  state,
  orderBy,
  extraFields = "",
) => `query($owner: String!, $name: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) { issues(states: [${state}], first: $first, after: $after,
    orderBy: { field: ${orderBy}, direction: DESC }) {
    pageInfo { hasNextPage endCursor } nodes { ${ISSUE_FIELDS} ${extraFields} } } } }`;
const ISSUE = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { ${ISSUE_FIELDS} body
    blocking(first: ${BLOCKERS}) { nodes { ${RELATED_ISSUE_FIELDS} } }
    comments(first: ${COMMENTS}) { nodes { author { login avatarUrl } createdAt body } } } } }`;

// The statuses a person can pick. In review follows from a linked pull request, so it can't be set.
const SETTABLE_STATUSES = ["todo", "in-progress", "done", "canceled"];

/** @param {string} id */
const issueNumber = (id) => Number(String(id).replace(/^#/, ""));

/** @param {GitHubPullRequestNode} pullRequest */
function pullRequestStatus({ state, isDraft }) {
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  return isDraft ? "draft" : "open";
}

/**
 * Null when GitHub reports no checks on the pull request's last commit.
 * @param {GitHubPullRequestNode} pullRequest
 */
function checksFailing({ commits }) {
  const checkState = commits?.nodes[0]?.commit.statusCheckRollup?.state;
  return checkState ? ["FAILURE", "ERROR"].includes(checkState) : null;
}

/**
 * @param {GitHubIssueNode} node
 * @param {PullRequest[]} pullRequests
 */
function statusOf(node, pullRequests) {
  if (node.state === "CLOSED") return node.stateReason === "COMPLETED" ? "done" : "canceled";
  if (pullRequests.some((pullRequest) => pullRequest.status !== "closed")) return "in-review";
  return node.assignees.nodes.length ? "in-progress" : "todo";
}

// The branch GitHub's "Create a branch" names for an issue: its number, then its title as a slug.
/** @param {GitHubIssueNode} node */
function suggestedBranch(node) {
  const slug = node.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, BRANCH_SLUG_LENGTH)
    .replace(/^-+|-+$/g, "");
  return slug ? `${node.number}-${slug}` : String(node.number);
}

// Closed issues are only listed once Done or Canceled is expanded, so only the open ones block or are blocked.
/**
 * @param {RelatedIssueNode[]} nodes
 * @param {string} repo
 */
function openIssueIds(nodes, repo) {
  return nodes
    .filter((related) => related.state === "OPEN")
    .map((related) =>
      related.repository.nameWithOwner === repo
        ? `#${related.number}`
        : `${related.repository.nameWithOwner}#${related.number}`,
    );
}

/**
 * @param {GitHubIssueNode} node
 * @param {string} repo
 * @param {Map<string, string>} kept The branches kept-branches.js recorded.
 * @returns {Issue}
 */
function toIssue(node, repo, kept) {
  const pullRequests = node.closedByPullRequestsReferences.nodes.map((pullRequest) => ({
    url: pullRequest.url,
    title: pullRequest.title,
    repo: pullRequest.repository.nameWithOwner.split("/").pop(),
    fullRepo: pullRequest.repository.nameWithOwner,
    number: pullRequest.number,
    status: pullRequestStatus(pullRequest),
    branch: pullRequest.headRefName,
    checksFailing: checksFailing(pullRequest),
  }));
  const open = pullRequests.find(
    (pullRequest) => pullRequest.fullRepo === repo && ["open", "draft"].includes(pullRequest.status),
  );
  const [assignee] = node.assignees.nodes;
  const labels = node.labels.nodes;
  return {
    id: `#${node.number}`,
    number: node.number,
    title: node.title,
    status: statusOf(node, pullRequests),
    priority: 0,
    order: null,
    labels: labels.map((label) => label.name),
    labelColors: Object.fromEntries(labels.map((label) => [label.name, `#${label.color}`])),
    blockedBy: openIssueIds(node.blockedBy.nodes, repo),
    blocks: node.blocking ? openIssueIds(node.blocking.nodes, repo) : null,
    branch: open?.branch ?? kept.get(`#${node.number}`) ?? suggestedBranch(node),
    assignee: assignee ? assignee.name || assignee.login : "Unassigned",
    assigneeAvatar: assignee?.avatarUrl ?? null,
    assigneeLogins: node.assignees.nodes.map((each) => each.login),
    creator: node.author ? node.author.name || node.author.login : null,
    creatorAvatar: node.author?.avatarUrl ?? null,
    due: node.milestone?.dueOn?.slice(0, 10) ?? null,
    created: node.createdAt,
    completed: node.state === "CLOSED" ? node.closedAt : null,
    body: node.body === undefined ? null : (node.body ?? "").trim(),
    comments:
      node.comments?.nodes.map((comment) => ({
        author: comment.author?.login ?? "ghost",
        avatar: comment.author?.avatarUrl ?? null,
        created: comment.createdAt,
        body: comment.body.trim(),
      })) ?? null,
    pullRequests,
    updated: node.updatedAt,
    url: node.url,
  };
}

// The signed-in GitHub user's login, read once.
/** @type {string | null} */
let viewerLogin = null;

// Each main checkout's origin repository as "owner/name", looked up once while the process runs; a failed
// lookup is forgotten so the next refresh asks again.
/** @type {Map<string, Promise<string>>} */
const originRepositories = new Map();

/**
 * @param {string} root
 * @param {Gh} gh
 */
function originRepository(root, gh) {
  if (!originRepositories.has(root)) {
    const lookup = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).then((stdout) =>
      stdout.trim(),
    );
    lookup.catch(() => originRepositories.delete(root));
    originRepositories.set(root, lookup);
  }
  return originRepositories.get(root);
}

// Runs the GitHub CLI in the main checkout `root`, resolving with its output.
/** @param {string} root */
const ghIn = (root) => async (/** @type {string[]} */ args) => {
  const result = await exec("gh", args, { cwd: root }).catch(noResult);
  if (!result) throw await ghMissing();
  if (result.code !== 0) throw ghFailed(result.stderr.trim().split("\n").pop() || `gh ${args[0]} failed`);
  return result.stdout;
};

// Throws the problem that stops the GitHub CLI from answering as the person: not installed, or not logged in.
export async function checkGitHubLogin() {
  await checkGhInstalled();
  await checkGhLoggedIn();
}

export async function checkGhInstalled() {
  const installed = await exec("gh", ["--version"]).catch(noResult);
  if (installed?.code !== 0) throw await ghMissing();
}

export async function checkGhLoggedIn() {
  const auth = await exec("gh", ["auth", "status", "--hostname", "github.com"]).catch(noResult);
  if (auth?.code !== 0) throw ghLoggedOut();
}

// The repository a GitHub-tracked main checkout's issues live in, as "owner/name".
/**
 * @param {string} root
 * @param {Setting} setting
 * @returns {string | Promise<string>}
 */
export const githubRepository = (root, setting) => setting.repo ?? originRepository(root, ghIn(root));

/**
 * @param {Project} project
 * @param {Setting} setting
 * @returns {Promise<Tracker | null>}
 */
export async function githubTracker({ root: projectRoot, on }, setting) {
  if (on != null) return null;
  const root = await mainCheckout(projectRoot, on);
  const gh = ghIn(root);
  const repo = await githubRepository(root, setting);
  const [owner, name] = repo.split("/");

  /**
   * @param {string} query
   * @param {Record<string, string | number | null>} variables
   * @returns {Promise<any>} The GraphQL answer's `data`, whose shape each query decides.
   */
  async function graphql(query, variables) {
    const args = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
    for (const [key, value] of Object.entries(variables)) {
      if (value !== null) args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
    }
    const answer = JSON.parse(await gh(args));
    if (answer.errors?.length) throw new Error(answer.errors[0].message);
    return answer.data;
  }

  /**
   * @param {string} query
   * @param {{ pages: number, size: number }} pageLimit
   */
  async function issuePages(query, pageLimit) {
    /** @type {GitHubIssueNode[]} */
    const nodes = [];
    /** @type {string | null} */
    let after = null;
    for (let page = 0; page < pageLimit.pages; page++) {
      const { issues } = (await graphql(query, { first: pageLimit.size, after })).repository;
      nodes.push(...issues.nodes);
      if (!issues.pageInfo.hasNextPage) break;
      after = issues.pageInfo.endCursor;
    }
    return nodes;
  }

  async function viewer() {
    viewerLogin ??= (await gh(["api", "user", "--jq", ".login"])).trim();
    return viewerLogin;
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string, string>} fields
   */
  const rest = (method, path, fields) =>
    gh([
      "api",
      "-X",
      method,
      `repos/${repo}/${path}`,
      ...Object.entries(fields).flatMap(([key, value]) => ["-f", `${key}=${value}`]),
    ]);
  /**
   * @param {Issue} issue
   * @param {Record<string, string>} fields
   */
  const editIssue = (issue, fields) => rest("PATCH", `issues/${issue.number}`, fields);
  /**
   * @param {Issue} issue
   * @param {string} method
   * @param {string} login
   */
  const assignees = (issue, method, login) =>
    rest(method, `issues/${issue.number}/assignees`, { "assignees[]": login });

  /** @param {GitHubIssueNode[]} nodes */
  async function toIssues(nodes) {
    const kept = await keptBranches(root);
    return nodes.map((node) => toIssue(node, repo, kept));
  }

  /**
   * @param {string} id
   * @returns {Promise<GitHubIssueNode | null>}
   */
  async function issueNode(id) {
    const number = issueNumber(id);
    if (!Number.isInteger(number)) return null;
    const answer = await graphql(ISSUE, { number }).catch(noResult);
    return answer?.repository?.issue ?? null;
  }

  /** @param {string} id */
  async function get(id) {
    const node = await issueNode(id);
    return node ? (await toIssues([node]))[0] : null;
  }

  // The title and body save in one request, only over those `issue` was read with, so edits made on GitHub meanwhile
  // are never overwritten.
  /**
   * @param {Issue} issue
   * @param {{ title?: string, body?: string }} edit
   */
  async function saveText(issue, { title, body }) {
    const node = await issueNode(issue.id);
    refuseStaleEdit(issue, node && (await toIssues([node]))[0], { title, body }, "on GitHub");
    if (title !== undefined) await keepBranch(root, issue.id, suggestedBranch(node));
    await editIssue(issue, { ...(title !== undefined && { title }), ...(body !== undefined && { body }) });
  }

  async function labels() {
    /** @type {{ name: string }[]} */
    const found = JSON.parse(
      await gh(["label", "list", "--repo", repo, "--json", "name", "--limit", String(MAX_LABELS)]),
    );
    return found.map((label) => label.name);
  }

  /**
   * @param {Issue} issue
   * @param {string[]} addLabels
   * @param {string[]} removeLabels
   */
  async function changeLabels(issue, addLabels, removeLabels) {
    refuseUnknownLabels([...addLabels, ...removeLabels], await labels(), repo);
    await gh([
      "issue",
      "edit",
      String(issue.number),
      "--repo",
      repo,
      ...addLabels.flatMap((name) => ["--add-label", name]),
      ...removeLabels.flatMap((name) => ["--remove-label", name]),
    ]);
  }

  /**
   * @param {Issue} issue
   * @param {string} status
   */
  async function setStatus(issue, status) {
    if (!SETTABLE_STATUSES.includes(status)) throw new Error(`GitHub issues can't be set to ${status}`);
    if (status === "done") return editIssue(issue, { state: "closed", state_reason: "completed" });
    if (status === "canceled") return editIssue(issue, { state: "closed", state_reason: "not_planned" });
    if (issue.status === "done" || issue.status === "canceled") await editIssue(issue, { state: "open" });
    const login = await viewer(),
      current = await get(issue.id);
    if (!current) throw new Error(`${issue.id} no longer exists`);
    if (status === "in-progress" && !current.assigneeLogins.length) await assignees(issue, "POST", login);
    if (status === "todo" && current.assigneeLogins.includes(login)) await assignees(issue, "DELETE", login);
  }

  // The REST ID GitHub's dependencies API takes for an issue, #N or owner/name#N, in place of its number; null when
  // there's no such issue, or it's a pull request.
  /** @param {string} id */
  async function restIssueId(id) {
    const match = /^(?:([^\s/#]+\/[^\s/#]+))?#?(\d+)$/.exec(id);
    if (!match) return null;
    const [, issueRepo = repo, number] = match;
    const answer = await gh([
      "api",
      `repos/${issueRepo}/issues/${number}`,
      "--jq",
      "select(.pull_request == null) | .id",
    ])
      .then((stdout) => stdout.trim())
      .catch(noResult);
    return answer || null;
  }

  // The REST IDs of the issues by `ids`, refused when one isn't an issue.
  /** @param {string[]} ids */
  async function restIssueIds(ids) {
    const restIds = await Promise.all(ids.map(restIssueId));
    const unknown = ids.filter((_, index) => !restIds[index]);
    if (unknown.length) throw new Error(`${repo} has no issue ${unknown.join(", ")}`);
    return restIds;
  }

  /** @param {number} number */
  const blockedByPath = (number) => `repos/${repo}/issues/${number}/dependencies/blocked_by`;

  /**
   * @param {number} number
   * @param {string} blockerId
   */
  const addBlocker = (number, blockerId) =>
    gh(["api", "-X", "POST", blockedByPath(number), "-F", `issue_id=${blockerId}`]);

  // Every ID is checked before anything changes: each must name an issue, and each to remove must block this one.
  /**
   * @param {Issue} issue
   * @param {string[]} addBlockers
   * @param {string[]} removeBlockers
   */
  async function changeBlockers(issue, addBlockers, removeBlockers) {
    const restIds = await restIssueIds([...addBlockers, ...removeBlockers]);
    const added = restIds.slice(0, addBlockers.length),
      removed = restIds.slice(addBlockers.length);
    if (removed.length) {
      const blockerIds = (await gh(["api", `${blockedByPath(issue.number)}?per_page=100`, "--jq", ".[].id"])).split(
        "\n",
      );
      const notBlocking = removeBlockers.filter((_, index) => !blockerIds.includes(removed[index]));
      if (notBlocking.length) throw new Error(`${issue.id} isn't blocked by ${notBlocking.join(", ")}`);
    }
    for (const blockerId of added) await addBlocker(issue.number, blockerId);
    for (const blockerId of removed) await gh(["api", "-X", "DELETE", `${blockedByPath(issue.number)}/${blockerId}`]);
  }

  /** @param {import("./index.js").NewIssue} fields */
  async function create({ title, body, labels: names = [], assignToMe = false, blockedBy = [], scope }) {
    if (scope !== undefined) throw new Error(`${repo} has one list, so it has no scope ${scope} to file an issue in`);
    if (names.length) refuseUnknownLabels(names, await labels(), repo);
    const blockerIds = await restIssueIds(blockedBy);
    const fields = [
      `title=${title}`,
      `body=${body}`,
      ...names.map((name) => `labels[]=${name}`),
      ...(assignToMe ? [`assignees[]=${await viewer()}`] : []),
    ];
    /** @type {{ number: number, html_url: string }} */
    const created = JSON.parse(
      await gh(["api", "-X", "POST", `repos/${repo}/issues`, ...fields.flatMap((field) => ["-f", field])]),
    );
    for (const blockerId of blockerIds) await addBlocker(created.number, blockerId);
    return { id: `#${created.number}`, url: created.html_url };
  }

  return {
    kind: "github",
    name: "GitHub",
    repo,
    writable: true,
    prioritized: false,
    statuses: SETTABLE_STATUSES,
    // Every open issue, and once Done or Canceled is expanded, the most recently closed ones.
    async list(_scopeId, loads = new Set()) {
      const lists = await Promise.all([
        issuePages(ISSUES("OPEN", "CREATED_AT"), { pages: MAX_PAGES, size: PAGE_SIZE }),
        loads.has("done") || loads.has("canceled")
          ? issuePages(ISSUES("CLOSED", "UPDATED_AT"), { pages: 1, size: RECENTLY_CLOSED })
          : [],
      ]);
      return toIssues(lists.flat());
    },
    deferred: () => ["done", "canceled"],
    recentlyClosed: RECENTLY_CLOSED,
    get,
    // GitHub's own search lags behind new issues, so the open issues are read with their bodies and matched here.
    async search(words) {
      const wanted = searchedWords(words);
      if (!wanted.length) return [];
      const nodes = await issuePages(ISSUES("OPEN", "CREATED_AT", "body"), { pages: MAX_PAGES, size: PAGE_SIZE });
      return bestMatches(await toIssues(nodes), wanted);
    },
    labels,
    // Priority and order have nowhere to go.
    async update(
      issue,
      { status, title, body, addLabels = [], removeLabels = [], addBlockers = [], removeBlockers = [] },
    ) {
      if (addLabels.length || removeLabels.length) await changeLabels(issue, addLabels, removeLabels);
      if (addBlockers.length || removeBlockers.length) await changeBlockers(issue, addBlockers, removeBlockers);
      if (title !== undefined || body !== undefined) await saveText(issue, { title, body });
      if (status !== undefined) await setStatus(issue, status);
    },
    // Claims an unassigned issue, reopening it if it was closed.
    async start(issue) {
      await setStatus(issue, "in-progress");
    },
    create,
    async comment(issue, body) {
      await rest("POST", `issues/${issue.number}/comments`, { body });
    },
  };
}
