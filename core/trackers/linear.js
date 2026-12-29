// Issues in Linear, for repositories whose entry in issues.json names a team (setting.js). The API key is the
// one secret, kept in ~/.config/issues/linear.json, or else in LINEAR_API_KEY.
// A repository lists one scope of issues at a time, every open issue assigned to you, across teams, by
// default. The team's issues waiting in triage, its other issues and its saved views are scopes, and its
// open projects are scopes too, each narrowed further to one of its milestones. Scopes other than a view and triage add the issues
// completed or merged most recently.
import { exec, readTextFile, writeTextFile } from "../host.js";
import { configFolder } from "../config-folder.js";
import { mainCheckout } from "../repository.js";
import { cachedLookup, forgetLookups } from "../lookups.js";
import { STATUSES, STATUS_LABELS as ISSUE_STATUS_LABELS, priorityRank } from "../issue.js";
import { keepBranch, keptBranches } from "./kept-branches.js";
import { refuseUnknownLabels } from "./labels.js";
import { bestMatches, searchedWords } from "./search.js";
import { refuseStaleEdit } from "./stale-edit.js";
import { projectIcon } from "./linear-project-icons.js";
import {
  linearKeyMissing,
  linearKeyUnreadable,
  linearKeyInvalid,
  LINEAR_KEY_FILE,
  LINEAR_KEY_PROBLEM,
  LINEAR_KEY_VARIABLE,
} from "./problems.js";

/** @typedef {import("./index.js").Issue} Issue */
/** @typedef {import("./index.js").Tracker} Tracker */
/** @typedef {import("./index.js").TrackerScope} TrackerScope */
/** @typedef {import("./index.js").Project} Project */
/** @typedef {import("./index.js").PullRequest} PullRequest */
/** @typedef {import("./setting.js").Setting} Setting */

/** @typedef {{ type: string, name: string }} LinearState */
/** @typedef {{ name: string, color?: string, parent?: { name: string } | null }} LinearLabel */
/** @typedef {{ url: string, title: string, sourceType: string, metadata: Record<string, any> }} LinearAttachment */
/** @typedef {{ nodes: LinearAttachment[] }} LinearAttachments */

/**
 * An issue as ISSUE_FIELDS selects it; `description`, `comments` and `relations` only come with ISSUE.
 * @typedef {object} LinearIssueNode
 * @property {string} id
 * @property {string} identifier
 * @property {string} title
 * @property {number | null} priority
 * @property {number | null} sortOrder
 * @property {string | null} branchName
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} completedAt
 * @property {string | null} dueDate
 * @property {string} url
 * @property {string | null} slaBreachesAt
 * @property {string | null} slaMediumRiskAt
 * @property {string | null} slaHighRiskAt
 * @property {{ id: string, name: string, avatarUrl: string | null } | null} assignee
 * @property {{ id: string, name: string, avatarUrl: string | null } | null} delegate
 * @property {{ name: string, avatarUrl: string | null } | null} creator
 * @property {LinearState} state
 * @property {{ id: string }} team
 * @property {{ id: string, name: string, color: string } | null} [project]
 * @property {{ nodes: (LinearLabel & { color: string })[] }} labels
 * @property {{ nodes: { type: string, issue: { identifier: string, state: LinearState } }[] }} inverseRelations
 * @property {{ nodes: { type: string, relatedIssue: { identifier: string, state: LinearState } }[] }} [relations]
 * @property {LinearAttachments} attachments
 * @property {string | null} [description]
 * @property {{ nodes: LinearComment[] }} [comments]
 */

/** @typedef {{ user: { name: string, avatarUrl: string | null } | null, botActor: { name: string, avatarUrl: string | null } | null, createdAt: string, body: string }} LinearComment */

/**
 * @typedef {object} LinearProject
 * @property {string} id
 * @property {string} name
 * @property {string} url
 * @property {number} [priority]
 * @property {string | null} [icon]
 * @property {`#${string}` | null} [color]
 * @property {{ name: string, type: string }} [status]
 * @property {{ nodes: { id: string, name: string, sortOrder: number }[] }} projectMilestones
 */

/** @typedef {{ name: string, projects: LinearProject[] }} LinearTeam */
/** @typedef {{ id: string, name: string, type: string, position: number }} LinearWorkflowState */
/** @typedef {{ teamKey: string, path: string, views: { name: string, id: string }[] }} RepoConfig */

/**
 * @typedef {(query: string, variables?: Record<string, any>) => Promise<any>} LinearClient
 * Linear's GraphQL `data`, whose shape each query decides.
 */

/**
 * @template T
 * @typedef {{ nodes: T[], pageInfo: { hasNextPage: boolean, endCursor: string | null } }} Connection
 */
/** @typedef {LinearLabel & { id: string, isGroup: boolean }} LinearLabelNode */
/** @typedef {Connection<LinearIssueNode>} IssueConnection */

/** @type {() => null} */
const noResult = () => null;

const STATUS_LABELS = /** @type {Record<string, string>} */ (ISSUE_STATUS_LABELS);
const API_URL = "https://api.linear.app/graphql";
// Linear refuses a query costing over 10,000, roughly each page's size times its nested lists.
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const RECENTLY_FINISHED = 10;
const COMMENTS = 100;
// How long a view's saved filter, or a team's name and projects, is reused before it is read again, to pick up
// edits made in Linear.
const VIEW_FILTER_TTL_MS = 10 * 60 * 1000;
const TEAM_TTL_MS = 10 * 60 * 1000;

// Lists leave out descriptions, by far the largest field, and an issue's description loads when it opens.
const ISSUE_FIELDS = `id identifier title priority sortOrder branchName createdAt updatedAt completedAt dueDate url
  slaBreachesAt slaMediumRiskAt slaHighRiskAt assignee { id name avatarUrl } delegate { id name avatarUrl }
  creator { name avatarUrl }
  state { type name } team { id }
  project { id name color }
  labels(first: 10) { nodes { name color parent { name } } }
  inverseRelations(first: 20) { nodes { type issue { identifier state { type name } } } }
  attachments(first: 10) { nodes { url title sourceType metadata } }`;

const PAGE = `pageInfo { hasNextPage endCursor } nodes { ${ISSUE_FIELDS} }`;
// Started states named Merged count as done, so they are listed with the finished issues instead.
const MERGED_STATE = { type: { eq: "started" }, name: { containsIgnoreCase: "merged" } };
const TRIAGE_STATE = { type: { eq: "triage" } };
// Open states, leaving out the state types named too, such as backlog until its group is expanded.
/** @param {string[]} without */
const openState = (...without) => ({
  type: { nin: ["completed", "canceled", "duplicate", ...without] },
  name: { notContainsIgnoreCase: "merged" },
});
const FINISHED_STATES = [{ type: { eq: "completed" } }, MERGED_STATE];
const CANCELED_STATE = { type: { in: ["canceled", "duplicate"] } };

const MY_ISSUES = `query($state: WorkflowStateFilter, $first: Int!, $after: String) { viewer {
  assignedIssues(first: $first, after: $after, orderBy: updatedAt, filter: { state: $state }) { ${PAGE} } } }`;
const TEAM_ISSUES = `query($team: String!, $state: WorkflowStateFilter, $first: Int!, $after: String) {
  issues(first: $first, after: $after, orderBy: updatedAt, filter: { team: { key: { eq: $team } }, state: $state }) { ${PAGE} } }`;
const VIEW_FILTER = `query($view: String!) { customView(id: $view) { filterData team { id } } }`;
/** @param {string} teamId */
const teamOrSubTeam = (teamId) => ({
  team: { or: [{ id: { eq: teamId } }, { ancestors: { some: { id: { eq: teamId } } } }] },
});
const FILTERED_ISSUES_IN_STATE = `query($filter: IssueFilter!, $state: WorkflowStateFilter, $first: Int!, $after: String) {
  issues(first: $first, after: $after, orderBy: updatedAt, filter: { and: [$filter, { state: $state }] }) { ${PAGE} } }`;
const FILTERED_ISSUES_WITH_BODIES = `query($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(first: $first, after: $after, orderBy: updatedAt, filter: $filter) {
    pageInfo { hasNextPage endCursor } nodes { ${ISSUE_FIELDS} description } } }`;
const TEAM_PROJECTS = `query($team: String!) { team(id: $team) { name
  projects(first: 50, filter: { status: { type: { nin: ["completed", "canceled"] } } }) { nodes {
    id name url priority icon color status { name type } projectMilestones(first: 50) { nodes { id name sortOrder } } } } } }`;

const ISSUE = `query($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description
  relations(first: 20) { nodes { type relatedIssue { identifier state { type name } } } }
  comments(first: ${COMMENTS}, orderBy: createdAt) { nodes { user { name avatarUrl } botActor { name avatarUrl } createdAt body } } } }`;
const TEAM_STATES = `query($id: String!) { team(id: $id) { states { nodes { id name type position } } } }`;
const ASSIGNEE_AND_VIEWER = `query($id: String!) { viewer { id } issue(id: $id) { assignee { id } } }`;
const VIEWER = "query { viewer { id } }";
const UPDATE = `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`;
// A team's labels include the workspace's and those it inherits from a parent team.
const TEAM_LABELS = `query($team: String!, $first: Int!, $after: String) { team(id: $team) {
  labels(first: $first, after: $after) { pageInfo { hasNextPage endCursor } nodes { id name isGroup parent { name } } } } }`;
const ADD_LABEL = `mutation($id: String!, $labelId: String!) { issueAddLabel(id: $id, labelId: $labelId) { success } }`;
const REMOVE_LABEL = `mutation($id: String!, $labelId: String!) { issueRemoveLabel(id: $id, labelId: $labelId) { success } }`;
const TEAM_ID = `query($team: String!) { team(id: $team) { id } }`;
const CREATE = `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { issue { id identifier url } } }`;
const CREATE_RELATION = `mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`;
const DELETE_RELATION = `mutation($id: String!) { issueRelationDelete(id: $id) { success } }`;
// Every relation in which another issue blocks this one, finished blockers included, to find the one to delete.
const BLOCKING_RELATIONS = `query($id: String!) { issue(id: $id) {
  inverseRelations(first: 100) { nodes { id type issue { id } } } } }`;
const CREATE_COMMENT = `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`;

// A label in a label group is named after its group too, since names repeat across groups: "cloud-agent > one-shot".
/** @param {LinearLabel} label */
const labelName = (label) => (label.parent ? `${label.parent.name} > ${label.name}` : label.name);
/** @param {LinearLabel} label */
const labelPartsOf = (label) => (label.parent ? { group: label.parent.name, value: label.name } : null);

// Linear's workflow state types, as STATUSES (issue.js). Started states split in three: one named for
// review is In review, one named Merged is Done, and the rest are In progress.
/** @type {Record<string, string[]>} */
const STATUS_TYPES = {
  triage: ["triage"],
  backlog: ["backlog"],
  todo: ["unstarted"],
  "in-progress": ["started"],
  "in-review": ["started"],
  done: ["completed"],
  canceled: ["canceled", "duplicate"],
};
/** @param {LinearState} state */
const isReviewState = (state) => /review/i.test(state.name);
/** @param {LinearState} state */
const isMergedState = (state) => /merged/i.test(state.name);
/** @param {LinearState} state */
function statusOf(state) {
  if (state.type === "started" && isMergedState(state)) return "done";
  if (state.type === "started") return isReviewState(state) ? "in-review" : "in-progress";
  return Object.keys(STATUS_TYPES).find((status) => STATUS_TYPES[status].includes(state.type)) ?? state.type;
}
/** @param {LinearState} state */
const isFinished = (state) => ["done", "canceled"].includes(statusOf(state));

// GitHub's pull requests attached to an issue: { url, title, repo, number, status, branch, checksFailing },
// where status is Linear's, such as "open", "draft", "inReview", "approved", "merged" or "closed". Linear's
// attachment metadata carries no check state, so checksFailing is always null.
/**
 * @param {LinearAttachments} attachments
 * @returns {PullRequest[]}
 */
function pullRequestsOf(attachments) {
  return attachments.nodes
    .filter((attachment) => attachment.sourceType === "github" && /\/pull\/\d+/.test(attachment.url))
    .map(({ url, title, metadata }) => ({
      url,
      title: metadata.title ?? title,
      repo: metadata.repoName ?? null,
      number: metadata.number ?? null,
      status: metadata.draft && !["merged", "closed"].includes(metadata.status) ? "draft" : (metadata.status ?? "open"),
      branch: metadata.branch ?? null,
      checksFailing: /** @type {boolean | null} */ (null),
    }));
}

// A view's URL ends in its name and its ID, which the API takes in place of the view's UUID:
// …/view/checkout-bugs-a8875271fcf5 is a8875271fcf5.
/** @param {string} url */
const viewId = (url) =>
  url
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .pop()
    .split("-")
    .pop();

/**
 * @param {string} root
 * @param {Setting} setting
 * @returns {RepoConfig}
 */
function repoConfig(root, { team, views = {} }) {
  return { teamKey: team, path: root, views: Object.entries(views).map(([name, url]) => ({ name, id: viewId(url) })) };
}

export const linearKeyPath = () => `${configFolder()}/linear.json`;

// The key file's text and fields, which are none when it's missing or isn't a JSON object.
/** @returns {Promise<{ text: string | null, fields: Record<string, any>, valid: boolean }>} */
async function readKeyFile() {
  const text = await readTextFile(linearKeyPath()).catch(noResult);
  try {
    const fields = JSON.parse(text ?? "{}");
    return { text, fields: fields && typeof fields === "object" && !Array.isArray(fields) ? fields : {}, valid: true };
  } catch {
    return { text, fields: {}, valid: false };
  }
}

/**
 * @param {string} command
 * @param {string[]} args
 */
async function run(command, args) {
  const result = await exec(command, args);
  if (result.code !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr.trim()}`);
}

async function restrictKeyFile() {
  const path = linearKeyPath();
  const restricted = await exec("chmod", ["600", path]);
  if (restricted.code !== 0)
    throw new Error(`Could not make ${path} readable only by you: ${restricted.stderr.trim()}`);
}

// Writes the key to the key file, keeping its other fields, readable only by the person.
/**
 * @param {string} apiKey
 * @param {{ text: string | null, fields: Record<string, any> }} keyFile
 */
async function saveInKeyFile(apiKey, { text, fields }) {
  await run("mkdir", ["-p", configFolder()]);
  await writeTextFile(linearKeyPath(), `${JSON.stringify({ ...fields, apiKey }, null, 2)}\n`, text);
  await restrictKeyFile();
}

const FIELD = "\x1e";
const PRINT_KEY_VARIABLE = `printf '${FIELD}%s${FIELD}' "$LINEAR_API_KEY"`;
// An app started from the Dock doesn't load the shell profile, so a variable missing from its own environment
// comes from the person's interactive login shell.
const ASK_FOR_KEY_VARIABLE = `[ -n "$LINEAR_API_KEY" ] && exec /bin/sh -c "$1"; exec "\${SHELL:-/bin/sh}" -lic "$1"`;

// The key in LINEAR_API_KEY, or null when it's unset.
async function keyVariable() {
  const result = await exec("sh", ["-c", ASK_FOR_KEY_VARIABLE, "sh", PRINT_KEY_VARIABLE]).catch(noResult);
  const fields = result?.stdout.split(FIELD) ?? [];
  return (fields.length >= 3 && fields.at(-2)?.trim()) || null;
}

// The key and the store it came from, `apiKey` in the key file else LINEAR_API_KEY; null when there's none.
/** @typedef {{ apiKey: string, store: string }} StoredKey */
const cachedApiKey = cachedLookup();
const readApiKey = () =>
  cachedApiKey("apiKey", async () => {
    const keyFile = await readKeyFile();
    if (!keyFile.valid) throw linearKeyUnreadable("it isn't valid JSON");
    if (keyFile.fields.apiKey) return { apiKey: keyFile.fields.apiKey, store: LINEAR_KEY_FILE };
    const variableKey = await keyVariable();
    return variableKey ? { apiKey: variableKey, store: LINEAR_KEY_VARIABLE } : null;
  });

// A function that asks Linear's API a query with the person's API key: (query, variables) → its data.
/** @returns {Promise<LinearClient>} */
export async function linearClient() {
  const storedKey = /** @type {StoredKey | null} */ (await readApiKey());
  if (!storedKey) throw linearKeyMissing();
  const { apiKey, store } = storedKey;
  return (query, variables = {}) => request(apiKey, query, variables, store);
}

// Saves the API key in the key file once Linear accepts it. A key Linear refuses rejects and saves nothing.
/** @param {string} apiKey */
export async function saveLinearKey(apiKey) {
  try {
    await request(apiKey, VIEWER, {});
  } catch (/** @type {any} */ e) {
    throw e.code === LINEAR_KEY_PROBLEM ? new Error("Linear refused this API key, so it wasn't saved.") : e;
  }
  await saveInKeyFile(apiKey, await readKeyFile());
  forgetLookups();
}

// Linear's largest page, which holds every team a workspace has.
const TEAMS = "query { teams(first: 250) { nodes { key name } } }";

// The teams the person's API key can see, by name: [{ key, name }]. Without a usable key it throws the key's
// SetupProblem.
/** @returns {Promise<{ key: string, name: string }[]>} */
export async function linearTeams() {
  const linear = await linearClient();
  const answer = await linear(TEAMS);
  return /** @type {{ key: string, name: string }[]} */ (answer.teams.nodes)
    .map(({ key, name }) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Projects in the scope menu, by status: in progress, then planned, paused and backlog. Within a status, by
// priority (urgent first, "None" last).
const PROJECT_STATUS_ORDER = ["started", "planned", "paused", "backlog"];
/** @param {LinearProject} project */
const asRankable = (project) => /** @type {Issue} */ (/** @type {unknown} */ (project));
/** @param {LinearProject} project */
const statusRank = (project) => {
  const rank = PROJECT_STATUS_ORDER.indexOf(project.status?.type);
  return rank === -1 ? PROJECT_STATUS_ORDER.length : rank;
};

// The issue lists a repository can show: { id, label, icon?, iconColor?, team?, group?, subgroup?, milestones? }, its default
// first. My issues stands alone, then the team's lists and saved views under the team's name, then its
// projects, grouped under their status. A project scope lists its milestones as scopes of their own: { id, label }.
/**
 * @param {{ views: { name: string, id: string }[] }} repo
 * @param {LinearTeam} team
 * @returns {TrackerScope[]}
 */
export function scopesFor({ views }, { name: teamName, projects }) {
  const mine = { id: "mine", label: "My issues", icon: "mods/issues/icons/user.svg" };
  const teamScopes = [
    { id: "triage", label: "Triage" },
    { id: "team", label: "Issues" },
    ...views.map((view) => ({ id: `view:${view.id}`, label: view.name })),
  ].map((scope) => ({ ...scope, team: teamName, group: teamName }));
  const byStatusAndPriority = [...projects].sort(
    (a, b) => statusRank(a) - statusRank(b) || priorityRank(asRankable(a)) - priorityRank(asRankable(b)),
  );
  const projectScopes = byStatusAndPriority.map((project) => ({
    id: `project:${project.id}`,
    label: project.name,
    icon: projectIcon(project.icon),
    iconColor: project.color ?? undefined,
    team: teamName,
    group: `${teamName} Projects`,
    subgroup: project.status?.name,
    url: project.url,
    milestones: [...project.projectMilestones.nodes]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((milestone) => ({ id: `project:${project.id}:${milestone.id}`, label: milestone.name })),
  }));
  return [mine, ...teamScopes, ...projectScopes];
}

// The scope with this ID, a milestone's under its project: { scope, project, milestone }, or null.
/**
 * @param {TrackerScope[]} scopes
 * @param {string} scopeId
 * @returns {{ scope: TrackerScope, project: TrackerScope | null, milestone: TrackerScope | null } | null}
 */
export function findScope(scopes, scopeId) {
  for (const scope of scopes) {
    if (scope.id === scopeId) return { scope, project: scope.milestones ? scope : null, milestone: null };
    const milestone = scope.milestones?.find((each) => each.id === scopeId);
    if (milestone) return { scope: milestone, project: scope, milestone };
  }
  return null;
}

/**
 * @param {string} apiKey
 * @param {string} query
 * @param {Record<string, any>} variables
 * @param {string} [store]
 */
async function request(apiKey, query, variables, store = LINEAR_KEY_FILE) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey },
    body: JSON.stringify({ query, variables }),
  });
  if (response.status === 401) throw linearKeyInvalid(store);
  const json = /** @type {any} */ (JSON.parse(await response.text()));
  const error = json?.errors?.[0];
  if (error?.extensions?.code === "AUTHENTICATION_ERROR") throw linearKeyInvalid(store);
  if (error) throw new Error(error.extensions?.userPresentableMessage ?? error.message);
  if (!response.ok) throw new Error(`Linear answered ${response.status}`);
  return json.data;
}

// The branch work on the issue continues on: its open pull request's in this repository, where the work
// may sit on a branch other than the one Linear suggests, else the one it kept when its title changed
// (kept-branches.js), else Linear's.
/**
 * @param {LinearIssueNode} node
 * @param {PullRequest[]} pullRequests
 * @param {string | null} repoName
 * @param {Map<string, string>} kept
 */
function workBranch(node, pullRequests, repoName, kept) {
  const open = pullRequests.find(
    (pullRequest) =>
      pullRequest.repo === repoName && pullRequest.branch && !["merged", "closed"].includes(pullRequest.status),
  );
  return open?.branch ?? kept.get(node.identifier) ?? (node.branchName || null);
}

const cachedOriginRepoName = cachedLookup();

// The name of the GitHub repository origin points to, without its owner, as Linear's pull request
// attachments name it; null when origin isn't on GitHub.
/** @param {string} root */
export function originRepoName(root) {
  return cachedOriginRepoName(root, async () => {
    const origin = await exec("git", ["remote", "get-url", "origin"], { cwd: root }).catch(noResult);
    if (origin?.code !== 0) return null;
    return /github\.com[:/][^/\s]+\/([^/\s]+?)(?:\.git)?\s*$/.exec(origin.stdout)?.[1] ?? null;
  });
}

// Linear doesn't say which way `orderBy` sorts, so the comments are sorted here.
/** @param {LinearComment[]} comments */
function oldestFirst(comments) {
  return comments
    .map((comment) => ({
      author: comment.user?.name ?? comment.botActor?.name ?? "Unknown",
      avatar: (comment.user ?? comment.botActor)?.avatarUrl ?? null,
      created: comment.createdAt,
      body: comment.body.trim(),
    }))
    .sort((a, b) => a.created.localeCompare(b.created));
}

/**
 * @param {LinearIssueNode} node
 * @param {string | null} repoName
 * @param {Map<string, string>} kept The branches kept-branches.js recorded.
 * @returns {Issue}
 */
function toIssue(node, repoName, kept) {
  const pullRequests = pullRequestsOf(node.attachments);
  return {
    id: node.identifier,
    linearId: node.id,
    teamId: node.team.id,
    title: node.title,
    status: statusOf(node.state),
    priority: node.priority ?? 0,
    order: node.sortOrder ?? null,
    labels: node.labels.nodes.map(labelName),
    labelColors: Object.fromEntries(node.labels.nodes.map((label) => [labelName(label), label.color])),
    labelParts: Object.fromEntries(
      node.labels.nodes.filter((label) => label.parent).map((label) => [labelName(label), labelPartsOf(label)]),
    ),
    project: node.project ? { id: node.project.id, name: node.project.name, color: node.project.color } : null,
    // Linear keeps finished blockers as relations; only the unfinished ones still block.
    blockedBy: node.inverseRelations.nodes
      .filter((relation) => relation.type === "blocks" && !isFinished(relation.issue.state))
      .map((relation) => relation.issue.identifier),
    blocks: node.relations
      ? node.relations.nodes
          .filter((relation) => relation.type === "blocks" && !isFinished(relation.relatedIssue.state))
          .map((relation) => relation.relatedIssue.identifier)
      : null,
    branch: workBranch(node, pullRequests, repoName, kept),
    assigneeId: node.assignee?.id ?? null,
    assignee: node.assignee?.name ?? "Unassigned",
    assigneeAvatar: node.assignee?.avatarUrl ?? null,
    creator: node.creator?.name ?? null,
    creatorAvatar: node.creator?.avatarUrl ?? null,
    due: node.dueDate ?? null,
    sla: node.slaBreachesAt
      ? { breachesAt: node.slaBreachesAt, mediumRiskAt: node.slaMediumRiskAt, highRiskAt: node.slaHighRiskAt }
      : null,
    created: node.createdAt,
    completed: node.completedAt ?? null,
    body: node.description === undefined ? null : (node.description ?? "").trim(),
    comments: node.comments ? oldestFirst(node.comments.nodes) : null,
    pullRequests,
    updated: node.updatedAt,
    url: node.url,
    delegateId: node.delegate?.id ?? null,
    delegate: node.delegate?.name ?? null,
    delegateAvatar: node.delegate?.avatarUrl ?? null,
  };
}

// view ID → { filter, at }, and team key → { team, at }. Outlive each tracker, since a client
// may make a new one every refresh.
/** @type {Map<string, { filter: any, at: number }>} */
const viewFilters = new Map();
/** @type {Map<string, { team: LinearTeam, at: number }>} */
const teams = new Map();

// The team's name and its projects that aren't completed or canceled, with their milestones: { name,
// projects }. A failure names the team by its key and lists no projects, so the tracker's other scopes
// still work.
/**
 * @param {string} teamKey
 * @param {LinearClient} linear
 * @returns {Promise<LinearTeam>}
 */
async function teamOf(teamKey, linear) {
  const cached = teams.get(teamKey);
  if (cached && Date.now() - cached.at < TEAM_TTL_MS) return cached.team;
  try {
    const answer = (await linear(TEAM_PROJECTS, { team: teamKey })).team;
    const team = { name: answer?.name ?? teamKey, projects: answer?.projects.nodes ?? [] };
    teams.set(teamKey, { team, at: Date.now() });
    return team;
  } catch {
    return cached?.team ?? { name: teamKey, projects: [] };
  }
}

/**
 * @param {Project} project
 * @param {Setting | null} [setting]
 * @returns {Promise<Tracker | null>}
 */
export async function linearTracker({ root: projectRoot, on }, setting = null) {
  if (on != null) return null;
  const root = await mainCheckout(projectRoot, on);
  const repo = setting && repoConfig(root, setting);
  if (!repo) return null;
  const linear = await linearClient();
  const scopes = scopesFor(repo, await teamOf(repo.teamKey, linear));
  const repoName = await originRepoName(root);

  // Every page of the connection `connectionOf` picks out of each answer.
  /**
   * @template [T=LinearIssueNode]
   * @param {string} query
   * @param {Record<string, any>} variables
   * @param {(data: any) => Connection<T>} connectionOf
   */
  async function allPages(query, variables, connectionOf) {
    /** @type {T[]} */
    const nodes = [];
    /** @type {string | null} */
    let after = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const connection = connectionOf(await linear(query, { ...variables, first: PAGE_SIZE, after }));
      nodes.push(...connection.nodes);
      if (!connection.pageInfo.hasNextPage) break;
      after = connection.pageInfo.endCursor;
    }
    return nodes;
  }

  // The open issues in `open`, and once Done is expanded, each finished state's most recent issues,
  // completed and merged.
  /**
   * @param {string} query
   * @param {Record<string, any>} variables
   * @param {(data: any) => IssueConnection} connectionOf
   * @param {Record<string, any>} open
   * @param {Set<string>} loads
   */
  async function openAndRecentlyFinished(query, variables, connectionOf, open, loads) {
    /** @param {Record<string, any>} state */
    const recentlyFinished = (state) =>
      linear(query, { ...variables, state, first: RECENTLY_FINISHED }).then((data) => connectionOf(data).nodes);
    const lists = await Promise.all([
      allPages(query, { ...variables, state: open }, connectionOf),
      ...(loads.has("done") ? FINISHED_STATES.map(recentlyFinished) : []),
    ]);
    return lists.flat();
  }

  // A view's saved filter decides which issues it holds, finished ones included. Linear keeps the
  // team a view belongs to out of that filter, and a team's view includes its sub-teams' issues, so
  // a view filed under a parent team still lists the sub-team its filter names.
  /** @param {string} viewId */
  async function viewFilter(viewId) {
    const cached = viewFilters.get(viewId);
    if (cached && Date.now() - cached.at < VIEW_FILTER_TTL_MS) return cached.filter;
    const { customView } = await linear(VIEW_FILTER, { view: viewId });
    if (!customView) throw new Error(`Linear has no view ${viewId}`);
    const filter = customView.team
      ? { and: [customView.filterData, teamOrSubTeam(customView.team.id)] }
      : customView.filterData;
    viewFilters.set(viewId, { filter, at: Date.now() });
    return filter;
  }

  // Every issue the view holds in the states listed: open ones, and finished ones whose group is expanded.
  /**
   * @param {string} viewId
   * @param {Record<string, any>} open
   * @param {Set<string>} loads
   */
  async function viewIssues(viewId, open, loads) {
    const filter = await viewFilter(viewId);
    const states = [
      open,
      ...(loads.has("done") ? FINISHED_STATES : []),
      ...(loads.has("canceled") ? [CANCELED_STATE] : []),
    ];
    const lists = await Promise.all(
      states.map((state) => allPages(FILTERED_ISSUES_IN_STATE, { filter, state }, (data) => data.issues)),
    );
    return lists.flat();
  }

  // The groups a scope lists only once they are expanded: none for triage, which lists one state.
  /** @param {string} scopeId */
  function deferredGroups(scopeId) {
    if (scopeId === "triage") return [];
    return scopeId.startsWith("view:") ? ["backlog", "done", "canceled"] : ["backlog", "done"];
  }

  /**
   * @param {string} scopeId
   * @param {Set<string>} loads
   * @returns {Promise<LinearIssueNode[]>}
   */
  function issuesIn(scopeId, loads) {
    const open = openState(...(scopeId === "team" ? ["triage"] : []), ...(loads.has("backlog") ? [] : ["backlog"]));
    const [kind, projectId, milestoneId] = scopeId.split(":");
    if (kind === "project") {
      const filter = milestoneId
        ? { projectMilestone: { id: { eq: milestoneId } } }
        : { project: { id: { eq: projectId } } };
      return openAndRecentlyFinished(FILTERED_ISSUES_IN_STATE, { filter }, (data) => data.issues, open, loads);
    }
    if (scopeId === "triage")
      return allPages(TEAM_ISSUES, { team: repo.teamKey, state: TRIAGE_STATE }, (data) => data.issues);
    // The team's Issues list leaves out triage, which has a list of its own.
    if (scopeId === "team")
      return openAndRecentlyFinished(TEAM_ISSUES, { team: repo.teamKey }, (data) => data.issues, open, loads);
    if (scopeId.startsWith("view:")) return viewIssues(scopeId.slice(5), open, loads);
    return openAndRecentlyFinished(MY_ISSUES, {}, (data) => data.viewer.assignedIssues, open, loads);
  }

  /** @type {Map<string, Promise<LinearWorkflowState[]>>} */
  const teamStates = new Map();
  /** @param {string} teamId */
  function statesOf(teamId) {
    if (!teamStates.has(teamId))
      teamStates.set(
        teamId,
        linear(TEAM_STATES, { id: teamId }).then((data) => data.team.states.nodes),
      );
    return teamStates.get(teamId);
  }

  // The team's state named like the status (In Progress rather than In Review), else its first of that
  // type that maps back to the same status.
  /**
   * @param {Issue} issue
   * @param {string} status
   */
  async function stateFor(issue, status) {
    const candidates = (await statesOf(issue.teamId))
      .filter((state) => STATUS_TYPES[status]?.includes(state.type) && statusOf(state) === status)
      .sort((a, b) => a.position - b.position);
    const state =
      candidates.find((each) => each.name.toLowerCase() === STATUS_LABELS[status]?.toLowerCase()) ?? candidates[0];
    if (!state) throw new Error(`${issue.id}'s team has no ${STATUS_LABELS[status] ?? status} state`);
    return state.id;
  }

  /** @param {LinearIssueNode[]} nodes */
  async function toIssues(nodes) {
    const kept = await keptBranches(root);
    return nodes.map((node) => toIssue(node, repoName, kept));
  }

  /** @param {string} id */
  async function issueNode(id) {
    const { issue } = await linear(ISSUE, { id }).catch(() => ({
      issue: /** @type {LinearIssueNode | null} */ (null),
    }));
    return issue;
  }

  /** @param {string} id */
  async function get(id) {
    const node = await issueNode(id);
    return node ? (await toIssues([node]))[0] : null;
  }

  // The labels an issue in the team, by its key or ID, can take: { id, name, parts }, parts being null outside a group. Label groups can't be applied.
  /** @type {Map<string, Promise<{ id: string, name: string, parts: import("./index.js").LabelParts | null }[]>>} */
  const labelsByTeam = new Map();
  /** @param {string} team */
  function labelsOf(team) {
    if (!labelsByTeam.has(team)) {
      const labels = allPages(
        TEAM_LABELS,
        { team },
        (data) => /** @type {Connection<LinearLabelNode>} */ (data.team.labels),
      ).then((nodes) =>
        nodes
          .filter((label) => !label.isGroup)
          .map((label) => ({ id: label.id, name: labelName(label), parts: labelPartsOf(label) })),
      );
      labels.catch(() => labelsByTeam.delete(team));
      labelsByTeam.set(team, labels);
    }
    return labelsByTeam.get(team);
  }

  // Adds and removes labels one at a time, which leaves the issue's other labels alone, once every name is known.
  // Removing comes first, since an issue can have only one label from a group.
  /**
   * @param {Issue} issue
   * @param {string[]} addLabels
   * @param {string[]} removeLabels
   */
  async function changeLabels(issue, addLabels, removeLabels) {
    const labels = await labelsOf(issue.teamId);
    refuseUnknownLabels(
      [...addLabels, ...removeLabels],
      labels.map((label) => label.name),
      `${issue.id}'s team`,
    );
    /** @param {string} name */
    const labelId = (name) => labels.find((label) => label.name === name).id;
    for (const name of removeLabels) await linear(REMOVE_LABEL, { id: issue.linearId, labelId: labelId(name) });
    for (const name of addLabels) await linear(ADD_LABEL, { id: issue.linearId, labelId: labelId(name) });
  }

  // The issues by `ids`, refused when Linear can't find one.
  /** @param {string[]} ids */
  async function foundIssues(ids) {
    const issues = await Promise.all(ids.map(get));
    const unknown = ids.filter((_, index) => !issues[index]);
    if (unknown.length) throw new Error(`Linear has no issue ${unknown.join(", ")}`);
    return issues;
  }

  // A blocker is a relation in which it blocks the issue, as tracker.get reads blockers back.
  /**
   * @param {string} linearId
   * @param {Issue} blocker
   */
  const relateBlocker = (linearId, blocker) =>
    linear(CREATE_RELATION, { input: { issueId: blocker.linearId, relatedIssueId: linearId, type: "blocks" } });

  // Every ID is checked before anything changes: each must name an issue, and each to remove must block this one.
  /**
   * @param {Issue} issue
   * @param {string[]} addBlockers
   * @param {string[]} removeBlockers
   */
  async function changeBlockers(issue, addBlockers, removeBlockers) {
    const found = await foundIssues([...addBlockers, ...removeBlockers]);
    const added = found.slice(0, addBlockers.length),
      removed = found.slice(addBlockers.length);
    /** @type {{ id: string, type: string, issue: { id: string } }[]} */
    const relations = removed.length
      ? (await linear(BLOCKING_RELATIONS, { id: issue.linearId })).issue.inverseRelations.nodes
      : [];
    /** @param {Issue} blocker */
    const relationOf = (blocker) =>
      relations.find((relation) => relation.type === "blocks" && relation.issue.id === blocker.linearId);
    const notBlocking = removed.filter((blocker) => !relationOf(blocker)).map((blocker) => blocker.id);
    if (notBlocking.length) throw new Error(`${issue.id} isn't blocked by ${notBlocking.join(", ")}`);
    for (const blocker of added) await relateBlocker(issue.linearId, blocker);
    for (const blocker of removed) await linear(DELETE_RELATION, { id: relationOf(blocker).id });
  }

  /** @param {import("./index.js").NewIssue} fields */
  async function create({ title, body, labels: names = [], assignToMe = false, blockedBy = [], scope }) {
    const destination = scope === undefined ? null : findScope(scopes, scope);
    if (scope !== undefined && !destination?.project)
      throw new Error(`Linear team ${repo.teamKey} has no project or milestone scope ${scope}`);
    const teamLabels = await labelsOf(repo.teamKey);
    refuseUnknownLabels(
      names,
      teamLabels.map((label) => label.name),
      `Linear team ${repo.teamKey}`,
    );
    const blockers = await foundIssues(blockedBy);
    const { team } = await linear(TEAM_ID, { team: repo.teamKey });
    /** @type {Record<string, any>} */
    const input = {
      teamId: team.id,
      title,
      description: body,
      labelIds: names.map((name) => teamLabels.find((label) => label.name === name).id),
    };
    if (assignToMe) input.assigneeId = (await linear(VIEWER, {})).viewer.id;
    if (destination) {
      // A project's scope ID is project:<project ID>, and a milestone's project:<project ID>:<milestone ID>.
      const [, projectId, milestoneId] = destination.scope.id.split(":");
      input.projectId = projectId;
      if (milestoneId) input.projectMilestoneId = milestoneId;
    }
    const { issue } = (await linear(CREATE, { input })).issueCreate;
    for (const blocker of blockers) await relateBlocker(issue.id, blocker);
    return { id: issue.identifier, url: issue.url };
  }

  // Linear picks the team's open issues, triage and backlog included, holding any of the words; search.js ranks them.
  /** @param {string[]} words */
  async function search(words) {
    const wanted = searchedWords(words);
    if (!wanted.length) return [];
    const filter = {
      and: [
        { team: { key: { eq: repo.teamKey } } },
        { state: openState() },
        {
          or: wanted.flatMap((word) => [
            { title: { containsIgnoreCase: word } },
            { description: { containsIgnoreCase: word } },
          ]),
        },
      ],
    };
    const nodes = await allPages(FILTERED_ISSUES_WITH_BODIES, { filter }, (data) => data.issues);
    return bestMatches(await toIssues(nodes), wanted);
  }

  /** @type {Tracker} */
  const tracker = {
    kind: "linear",
    name: "Linear",
    team: repo.teamKey,
    writable: true,
    statuses: STATUSES,
    scopes,
    // An unknown scope, such as a view since removed from the config, lists the default.
    // `loads` names the deferred groups to list too, such as those a client shows expanded.
    async list(scopeId, loads = new Set()) {
      const scope = findScope(scopes, scopeId)?.scope ?? scopes[0];
      return toIssues(await issuesIn(scope.id, loads));
    },
    deferred: (scopeId) => deferredGroups((findScope(scopes, scopeId)?.scope ?? scopes[0]).id),
    get,
    search,
    async labels(issue) {
      return (await labelsOf(issue?.teamId ?? repo.teamKey)).map((label) => label.name);
    },
    async labelParts(issue) {
      const grouped = (await labelsOf(issue.teamId)).filter((label) => label.parts);
      return Object.fromEntries(grouped.map((label) => [label.name, label.parts]));
    },
    async viewerId() {
      return (await linear(VIEWER, {})).viewer.id;
    },
    // A new title or body only saves over the one `issue` was read with, so edits made in Linear
    // meanwhile are never overwritten.
    async update(issue, fields) {
      const {
          status,
          priority,
          order,
          title,
          body,
          addLabels = [],
          removeLabels = [],
          addBlockers = [],
          removeBlockers = [],
        } = fields,
        /** @type {Record<string, any>} */
        input = {};
      if (addLabels.length || removeLabels.length) await changeLabels(issue, addLabels, removeLabels);
      if (addBlockers.length || removeBlockers.length) await changeBlockers(issue, addBlockers, removeBlockers);
      if (status !== undefined) input.stateId = await stateFor(issue, status);
      if (priority !== undefined) input.priority = priority;
      if (order !== undefined) input.sortOrder = order;
      if (title !== undefined || body !== undefined) {
        const node = await issueNode(issue.id);
        refuseStaleEdit(issue, node && (await toIssues([node]))[0], { title, body }, "in Linear");
        if (title !== undefined) {
          await keepBranch(root, issue.id, node.branchName);
          input.title = title;
        }
        if (body !== undefined) input.description = body;
      }
      if (Object.keys(input).length) await linear(UPDATE, { id: issue.linearId, input });
    },
    // Claims an unassigned issue in the same save. The assignee is read fresh from Linear, since a list
    // shown from the cache may be out of date and someone else may have claimed it since.
    async start(issue) {
      /** @type {Record<string, any>} */
      const input = { stateId: await stateFor(issue, "in-progress") };
      const { viewer, issue: current } = await linear(ASSIGNEE_AND_VIEWER, { id: issue.linearId });
      if (!current) throw new Error(`${issue.id} no longer exists`);
      if (!current.assignee) input.assigneeId = viewer.id;
      await linear(UPDATE, { id: issue.linearId, input });
    },
    create,
    async comment(issue, body) {
      await linear(CREATE_COMMENT, { input: { issueId: issue.linearId, body } });
    },
  };
  return tracker;
}
