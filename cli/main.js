// The issues CLI's commands. Each answers for the git repository holding the current folder, on this computer.
import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { mainCheckout, repositoryRoot } from "../core/repository.js";
import { approvalSettings, startCommand, worktreeFolder } from "../core/trackers/setting.js";
import { linearTeams } from "../core/trackers/linear.js";
import { needsNewBranch, PRIORITIES, STATUSES } from "../core/issue.js";
import { checkMerge, finishVerifiedMerge, mergeIssue, MergeRefusal } from "../core/merge.js";
import { publishOpenIssue, publishScope, readSharedContext, touchChangedStamp } from "../core/shared-context.js";
import { AUTH_CHECKS, initializeMissingBeads } from "./auth.js";
import { findIssue, findIssueToWork, listOpenIssues, Refusal, trackerOf } from "./issue-lookup.js";
import { openIssueWorktree, openWorktree } from "./worktree.js";
import { config, ConfigRefusal, ConfigUsageError } from "./config.js";
import { finishedWork, finishInstructions } from "./finish.js";
import {
  cleanupLog,
  cleanUp,
  inspectCleanup,
  listCleanups,
  startCleanupAfterSession,
  waitUntilDone,
} from "./cleanup.js";
import { runTui } from "./tui/index.js";
import {
  bodyHash,
  ChangeRefusal,
  changeIssueBlockers,
  changeIssueLabels,
  checkIssueItems,
  commentOnIssue,
  createIssue,
  editIssueBody,
  MissingItemRefusal,
  setIssuePriority,
  setIssueStatus,
  setIssueTitle,
  startIssue,
} from "./change.js";

const PRIORITY_NAMES = PRIORITIES.map((name) => name.toLowerCase());

const USAGE = `Usage: issues [<command> [options]]

Without a command, issues opens the TUI, as issues tui does, when its input and output are a terminal; otherwise it
prints this help and exits with 2.

Commands:
  tui                      Open the issues panel in this terminal: list the repository's issues, read one, set its
                           status, priority or labels, edit its title and description in $VISUAL or $EDITOR, clean up a
                           finished one's worktree, or choose the repository's tracker.
                           Its footer shows its keys
  tracker [--json]         Print the tracker the repository's issues live in: its kind, name, Linear team or GitHub repository
  show <id> [--json]       Print an issue as the tracker reads it: title, status, labels, unfinished blockers, the
                           unfinished issues it blocks, branch, pull requests, body and comments (the first 100,
                           oldest first); --json: the whole issue, the issues it blocks as blocks, with the bodyHash
                           edit needs
  branch <id> [--json]     Print the branch an issue is worked on; refuse an issue an unfinished issue blocks
  setting <key>            Print one of the repository's settings, with its default applied: approval, onApproval,
                           waitForChecks, pushAfterMerge, worktreeFolder or startCommand
  config [show] [--json]   Print the repository's settings in issues.json, each with where it comes from: the
                           repository's entry, the top level or the default
  config tracker (linear <team> | github [<owner/name>] | beads)
                           Make the repository's issues come from a Linear team, by its key, GitHub Issues, origin's
                           repository unless one is named, or the main checkout's Beads database, keeping its other
                           settings
  config set <key> <value> [--all]
                           Set approval (ask or auto), onApproval (merge or pull-request), waitForChecks or
                           pushAfterMerge (true or false), worktreeSetup (a command), worktreeFolder (a folder) or
                           startCommand (the command that starts an issue in a new tab, <issueId> standing for its
                           ID) in the repository's entry, which needs a tracker first; --all: at the top level, for every
                           repository without its own, except worktreeSetup
  config clear <key> [--all]
                           Remove one of set's keys from the repository's entry, or the top level with --all, so the
                           top level's value or the default applies
  config views [--json]    Print the saved Linear views listed beside the team's lists: each name and URL
  config view add <name> <url>
                           Save a Linear view, https://linear.app/<workspace>/view/<view>, under a name, replacing a
                           view by that name and renaming one with that URL
  config view remove <name>
                           Remove a saved Linear view
                           Each config change refuses, changing nothing, a value issues.json doesn't take, and views
                           refuse a repository whose tracker isn't Linear
  auth <tracker>           Check the credentials a tracker needs are present: linear (an API key), github (gh logged in)
                           or beads (bd installed and a database in the main checkout); print the fix when they aren't
  auth beads --init        Make the main checkout's Beads database when it has none,
                           named with the initials of the checkout's folder name, then check as auth beads does
  teams [--json]           Print the Linear teams the API key can see, by name: each key and name. It works in any
                           folder, whatever the repository's tracker
  context [<words>...]     Print, as JSON, what /issues:create checks before writing: the tracker, after checking its
                           credentials as auth does, its labels (Linear's and GitHub's; null for Beads) and the first
                           10 issues search finds for <words>
  search <words>... [--json]
                           Print up to 20 unfinished issues, triage and backlog included, across the repository's
                           Linear team, GitHub repository or Beads database, whose title or body contains any of the
                           words of 4 or more letters, those containing the most first: ID, status and title;
                           --json: the issues as list --json prints them, with their bodies
  scopes [--json]          Print the issue lists the tracker offers, default first: each one's ID, label and group,
                           a project's milestones grouped under it
  list [<scope>] [--json]  Print the open issues listed in a scope, or the default one: ID, status and title
  publish-scope [<scope>] [--source <name>]
                           Publish a scope, or the default one, as the issues listed for the repository, which Claude
                           sessions in it are told; --source names the publisher, such as the client's name.
                           A tracker with one list has no scope to publish
  publish-open (<id> | --none) [--source <name>]
                           Publish the issue open in this checkout, which Claude sessions in it are told; --none: no
                           issue is open
  published                Print, as JSON, what is published for this checkout: { repo, checkout, scope, open }, repo
                           being the main checkout, scope the repository's published scope and open the open issue,
                           whose root names its checkout; each null when nothing is published
  announce-change          Tell clients watching ~/.config/issues that an issue changed, so they refresh
  finish <id> [--canceled | --discarded] [--checks-recorded]
                           End a finished issue session: check its work is finished (nothing uncommitted, and the
                           branch merged into main or, with onApproval pull-request, pushed with an open pull request
                           whose checks pass when waitForChecks is true) and print the final block the session ends
                           with, else list what's outstanding and exit 1. It changes nothing.
                           --canceled: the person canceled the work, so skip the checks; --discarded: the issue ended
                           in a decision recorded in an issue comment and its branch is deliberately not merged, so
                           skip the merged-or-pull-request check but still refuse uncommitted work; --checks-recorded: failing
                           checks are recorded in an issue comment as not caused by the branch
  cleanup <id>             Remove what a finished issue leaves on this computer: its worktree, its local branch and the
                           finished background Claude sessions that ran in the worktree; print what it removed. Refuse,
                           changing nothing, unless the issue is done, its branch is merged into main, directly or
                           through a merged pull request, the worktree has no uncommitted or untracked files, and no
                           other Claude session is using it. A background Claude session can clean up the worktree it
                           runs in: the checks run at once, then again when the session is done, before anything is
                           removed. It gives up when the session isn't done within 30 minutes, and writes what it did
                           to ~/.local/share/issues/cleanup.log. The main checkout and origin's branch are left alone
  cleanup --check <id>     Make every check cleanup makes and change nothing: exit 0 when cleanup would go through, else
                           print its refusal and exit 1
  cleanup --list [--json]  Print the repository's worktrees on an issue's branch: the issue's ID, the path, the branch
                           and whether it can be cleaned up or why not; --json: { issue: { id, title, status }, path,
                           branch, canCleanUp, problems }
  worktree <id> [--json]   Create or reuse the worktree on the issue's branch and print \`cd <path>\`; --json: print
                           { path, created } instead. A new worktree goes under the worktreeFolder setting and runs
                           the worktreeSetup command. An issue in triage, backlog or todo is first marked in
                           progress, as start does; a refused start only warns. Progress goes to stderr
  worktree --branch <branch> [--new] [--json]
                           Create or reuse a branch's worktree; --new: it can't be on origin yet, so don't fetch
  merge <id>               Merge the issue's branch into main in the main checkout and mark the issue done, then push
                           main when pushAfterMerge is true; refuse, changing nothing, when it can't merge cleanly or
                           onApproval is pull-request. When main moved on, so the merged tree differs from the
                           branch's, stop after the merge and print that main needs verifying, leaving the issue open
                           and main unpushed for merge --verified. When the main checkout is on the issue's branch,
                           switch it to main first, and back to the branch if the merge fails
  merge --check <id>       Make every check merge makes, including a trial merge that changes no checkout, and change
                           nothing: exit 0 when merge would go through, else print merge's refusal and exit 1
  merge --verified <id>    Once main is verified after a merge that needed it, mark the issue done, announce the change
                           and push main when pushAfterMerge is true; refuse, changing nothing, unless the issue's
                           branch is merged into main
  status <id> <status>     Set the issue's status and announce the change; refuse a status its tracker can't set.
                           The statuses: ${STATUSES.join(", ")}. On GitHub, done closes the issue as completed,
                           canceled closes it as not planned, and any other status reopens it
  priority <id> <priority> Set the issue's priority and announce the change; refuse a tracker whose issues have no
                           priority, as GitHub's. The priorities: ${PRIORITY_NAMES.join(", ")}
  title <id> <title>       Set the issue's title, one argument saved as given, and announce the change; refuse, changing
                           nothing, an empty title or one with a line break. An issue whose branch exists here or on
                           origin stays on it, by a record in this repository's git configuration
  start <id>               Mark the issue in progress, assigning the person where the tracker does, and announce the change
  edit <id> --body-file <file> --body-hash <hash>
                           Save the file, or standard input when <file> is -, as the issue's body and announce the
                           change; <hash> is the bodyHash show --json
                           printed, and the edit is refused, changing nothing, when the body changed since then
  check <id> [--except <n>]...
                           Check every unchecked task-list item (- [ ]) in the issue's body, save it as edit does and
                           announce the change, printing the items checked; --except <n>: leave the nth unchecked item,
                           counting from 1 in body order, unchecked. A body with nothing to check is left as it is
  label <id> [--add <name>]... [--remove <name>]...
                           Add and remove the issue's labels by name, keeping its others, and announce the change;
                           refuse, changing nothing, a name the tracker has no label by. A Linear label in a group
                           is named "group > name"
  blockers <id> [--add <id>]... [--remove <id>]...
                           Record issues as blocking the issue, or no longer blocking it, keeping its other relations,
                           and announce the change; refuse, changing nothing, an ID the tracker can't find or one to
                           remove that doesn't block the issue
  create --title <title> --body-file <file> [--label <name>]... [--assign-me] [--blocked-by <id>]... [--scope <scope>] [--json]
                           Create an issue in the tracker's default status with the file, or standard input when
                           <file> is -, as its body, announce the change and print its ID; --json: print { id, url },
                           url being null for Beads. --label: apply a label by name, refusing, creating nothing, a name
                           the tracker has no label by, except in Beads, which takes any; --assign-me: assign it to
                           the person, in Linear and GitHub; --blocked-by: record an issue as blocking it, refusing,
                           creating nothing, an ID the tracker can't find; --scope: file it in a Linear project, or a
                           project's milestone, by the scope ID scopes prints, refusing, creating nothing, any other
                           scope
  comment <id> --body-file <file>
                           Post the file's Markdown, or standard input's when <file> is -, as a comment on the issue
                           and announce the change; refuse, posting nothing, an empty body or an unknown issue

Options:
  -h, --help               Print this help`;

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// A command run with arguments it doesn't take, which exits with the usage status.
class UsageError extends Error {}

async function currentProject() {
  const root = await repositoryRoot({ cwd: process.cwd(), on: null });
  if (!root) throw new Error("not in a git repository");
  return { root, on: null };
}

const currentTracker = async () => trackerOf(await currentProject());

async function tracker(args) {
  const tracker = await currentTracker();
  const { kind, name, team = null, repo = null } = tracker;
  if (args.includes("--json")) console.log(JSON.stringify({ kind, name, team, repo }));
  else console.log([kind, name, team, repo].filter(Boolean).join("\t"));
}

function issueText(issue, { prioritized }) {
  const fields = [
    ["Status", issue.status],
    ["Priority", prioritized && PRIORITIES[issue.priority]],
    ["Labels", issue.labels.join(", ")],
    ["Blocked by", issue.blockedBy.join(", ")],
    ["Blocks", (issue.blocks ?? []).join(", ")],
    ["Branch", issue.branch],
    ["Assignee", issue.assignee],
    ["Due", issue.due],
    [
      "Pull requests",
      (issue.pullRequests ?? []).map((pullRequest) => `${pullRequest.url} (${pullRequest.status})`).join(", "),
    ],
    ["URL", issue.url],
    ["Updated", issue.updated],
  ];
  const lines = fields.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`);
  const sections = [[`${issue.id} ${issue.title}`, ...lines].join("\n")];
  if (issue.body) sections.push(issue.body);
  for (const comment of issue.comments ?? [])
    sections.push(`Comment by ${comment.author} on ${comment.created}:\n\n${comment.body}`);
  return sections.join("\n\n");
}

async function show(args) {
  const [id, ...rest] = args.filter((arg) => arg !== "--json");
  if (!id || rest.length || id.startsWith("-")) throw new UsageError("show needs one issue ID");
  const tracker = await currentTracker();
  const issue = await findIssue(tracker, id);
  console.log(
    args.includes("--json")
      ? JSON.stringify({ ...issue, bodyHash: bodyHash(issue.body) })
      : issueText(issue, { prioritized: tracker.prioritized !== false }),
  );
}

const issueToWork = async (id) => findIssueToWork(await currentTracker(), id);

async function branch(args) {
  const [id] = args.filter((arg) => !arg.startsWith("--"));
  if (!id) throw new Error("branch needs an issue ID");
  const issue = await issueToWork(id);
  if (args.includes("--json"))
    console.log(
      JSON.stringify({ id: issue.id, branch: issue.branch, new: needsNewBranch(issue), blockedBy: issue.blockedBy }),
    );
  else console.log(issue.branch);
}

const SETTINGS = {
  approval: approvalSettings,
  onApproval: approvalSettings,
  waitForChecks: approvalSettings,
  pushAfterMerge: approvalSettings,
  worktreeFolder: async (project) => ({ worktreeFolder: await worktreeFolder(project) }),
  startCommand: async (project) => ({ startCommand: await startCommand(project) }),
};

async function setting([key]) {
  const settings = SETTINGS[key];
  if (!settings)
    throw new UsageError(
      `setting ${key ? `has no key ${key}` : "needs a key"}; it knows ${Object.keys(SETTINGS).join(", ")}`,
    );
  const value = (await settings(await currentProject()))[key];
  if (value !== "") console.log(value);
}

async function configCommand(args) {
  try {
    const output = await config(await currentProject(), args);
    if (output) console.log(output);
  } catch (error) {
    if (error instanceof ConfigRefusal) throw new Refusal(error.message);
    if (error instanceof ConfigUsageError) throw new UsageError(error.message);
    throw error;
  }
}

function finishOptions(args) {
  const options = { id: null, canceled: false, checksRecorded: false, discarded: false };
  for (const arg of args) {
    if (arg === "--canceled") options.canceled = true;
    else if (arg === "--discarded") options.discarded = true;
    else if (arg === "--checks-recorded") options.checksRecorded = true;
    else if (arg.startsWith("-") || options.id) throw new UsageError(`finish: unexpected ${arg}`);
    else options.id = arg;
  }
  if (!options.id) throw new UsageError("finish needs an issue ID");
  return options;
}

async function finish(args) {
  const { id, canceled, checksRecorded, discarded } = finishOptions(args);
  if (canceled && discarded) throw new UsageError("finish: --canceled and --discarded can't be combined");
  const { onApproval, waitForChecks } = await approvalSettings(await currentProject());
  const work = await finishedWork({
    id,
    cwd: process.cwd(),
    onApproval,
    waitForChecks,
    canceled,
    checksRecorded,
    discarded,
  });
  if (work.outstanding.length) {
    throw new Refusal(
      [
        `${id} isn't finished, so nothing was changed. Outstanding:`,
        ...work.outstanding.map((item) => `  - ${item}`),
      ].join("\n"),
    );
  }
  console.log(`\n${finishInstructions({ id, result: work.result })}`);
}

function cleanupOptions(args) {
  const options = { id: null, check: false, list: false, json: false, afterSession: null };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--check") options.check = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--after-session" && args[index + 1]) options.afterSession = args[++index];
    else if (arg.startsWith("-") || options.id) throw new UsageError(`cleanup: unexpected ${arg}`);
    else options.id = arg;
  }
  if (options.list ? options.id || options.check || options.afterSession : !options.id)
    throw new UsageError("cleanup needs one issue ID, or --list alone");
  if (options.json && !options.list) throw new UsageError("cleanup: --json goes with --list");
  if (options.check && options.afterSession) throw new UsageError("cleanup: --check can't wait for a session");
  return options;
}

async function printCleanups({ json }) {
  const cleanups = await listCleanups({ tracker: await currentTracker(), project: await currentProject() });
  const rows = cleanups.map(({ issue: { id, title, status }, path, branch, problems }) => ({
    issue: { id, title, status },
    path,
    branch,
    canCleanUp: !problems.length,
    problems,
  }));
  if (json) console.log(JSON.stringify(rows));
  else
    for (const { issue, path, branch, canCleanUp, problems } of rows)
      console.log([issue.id, path, branch, canCleanUp ? "can be cleaned up" : problems.join(" ")].join("\t"));
}

async function cleanup(args) {
  const options = cleanupOptions(args);
  if (options.list) return printCleanups(options);
  const project = await currentProject();
  if (options.afterSession && !(await waitUntilDone(options.afterSession, project.root)))
    throw new Refusal(`${options.id}: the session wasn't done in time, so nothing was removed`);
  const tracker = await currentTracker();
  const inspection = await inspectCleanup({ issue: await findIssue(tracker, options.id), tracker, project });
  const { issue, path, branch, problems, ownSession } = inspection;
  if (problems.length) {
    throw new Refusal(
      [`${issue.id} can't be cleaned up, so nothing was removed:`, ...problems.map((item) => `  - ${item}`)].join("\n"),
    );
  }
  if (options.check) {
    console.log(`${issue.id} can be cleaned up${ownSession ? " once this session is done" : ""}: ${path} on ${branch}`);
    return;
  }
  if (ownSession) {
    await startCleanupAfterSession(inspection);
    console.log(
      `${issue.id} will be cleaned up once this session is done, if every check still passes then: ${path}, the ` +
        `branch ${branch} and this session. What happens is written to ${cleanupLog()}`,
    );
    return;
  }
  const result = await cleanUp(inspection);
  if (result.removed.length)
    console.log([`Cleaned up ${issue.id}:`, ...result.removed.map((item) => `  - removed ${item}`)].join("\n"));
  if (result.problems.length) throw new Refusal(result.problems.join("\n"));
}

async function auth([kind, ...rest]) {
  if (kind === "beads" && rest.length === 1 && rest[0] === "--init")
    return initializeMissingBeads(await currentProject());
  const check = AUTH_CHECKS[kind];
  if (!check || rest.length) throw new UsageError(`auth needs one tracker: ${Object.keys(AUTH_CHECKS).join(", ")}`);
  await check(currentProject);
}

async function teams(args) {
  if (args.some((arg) => arg !== "--json")) throw new UsageError("teams takes only --json");
  const linearTeamList = await linearTeams();
  if (args.includes("--json")) console.log(JSON.stringify(linearTeamList));
  else for (const { key, name } of linearTeamList) console.log(`${key}\t${name}`);
}

const MAX_SIMILAR_ISSUES = 10;

async function context(searchWords) {
  const tracker = await currentTracker();
  await AUTH_CHECKS[tracker.kind](currentProject);
  const [labels, matches] = await Promise.all([tracker.labels?.() ?? null, tracker.search(searchWords)]);
  const similarIssues = matches.slice(0, MAX_SIMILAR_ISSUES).map(({ id, title, status }) => ({ id, title, status }));
  const { kind, name, team = null, repo = null } = tracker;
  console.log(JSON.stringify({ tracker: { kind, name, team, repo }, labels, similarIssues }));
}

async function search(args) {
  const words = args.filter((arg) => arg !== "--json");
  if (!words.length) throw new UsageError("search needs at least one word");
  const issues = await (await currentTracker()).search(words);
  if (args.includes("--json")) console.log(JSON.stringify(issues));
  else for (const { id, status, title } of issues) console.log([id, status, title].join("\t"));
}

// A tracker with one list has no scopes; it stands in for that list.
const trackerScopes = (tracker) => tracker.scopes ?? [{ id: "default", label: tracker.name }];

const scopeRows = (scopes) =>
  scopes.flatMap((scope) => [
    scope,
    ...(scope.milestones ?? []).map((milestone) => ({ ...milestone, group: scope.label })),
  ]);

async function scopes(args) {
  const scopes = trackerScopes(await currentTracker());
  if (args.includes("--json")) console.log(JSON.stringify(scopes));
  else for (const { id, label, group } of scopeRows(scopes)) console.log([id, label, group].filter(Boolean).join("\t"));
}

// The scope ID to list the tracker's issues in: undefined for its default scope, or for a tracker with one list.
function listedScopeId(tracker, scopeId) {
  const rows = scopeRows(trackerScopes(tracker));
  if (scopeId && !rows.some((scope) => scope.id === scopeId)) {
    throw new Refusal(`${scopeId}: no such scope; the scopes are ${rows.map((scope) => scope.id).join(", ")}`);
  }
  return tracker.scopes ? scopeId : undefined;
}

async function list(args) {
  const [scopeId, ...extra] = args.filter((arg) => !arg.startsWith("--"));
  if (extra.length) throw new UsageError("list takes at most one scope");
  const tracker = await currentTracker();
  const issues = await listOpenIssues(tracker, listedScopeId(tracker, scopeId));
  if (args.includes("--json")) console.log(JSON.stringify(issues));
  else for (const { id, status, title } of issues) console.log([id, status, title].join("\t"));
}

// Splits off --source <name>, which the publish commands take, from the other arguments.
function publishOptions(command, args) {
  const rest = [];
  let source;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== "--source") rest.push(args[index]);
    else if (index + 1 < args.length) source = args[++index];
    else throw new UsageError(`${command}: --source needs a name`);
  }
  return { source, rest };
}

async function publishScopeCommand(args) {
  const { source, rest } = publishOptions("publish-scope", args);
  const [scopeId, ...extra] = rest;
  if (extra.length || scopeId?.startsWith("-")) throw new UsageError("publish-scope takes at most one scope");
  const tracker = await currentTracker();
  const { root, on } = await currentProject();
  const repo = await mainCheckout(root, on);
  if (!(await publishScope(repo, tracker, listedScopeId(tracker, scopeId), source))) {
    console.log(`${tracker.name} has one list, so there's no scope to publish`);
    return;
  }
  console.log(`Published ${scopeId ?? "the default scope"} for ${repo}`);
}

async function publishOpen(args) {
  const { source, rest } = publishOptions("publish-open", args);
  if (rest.length !== 1) throw new UsageError("publish-open needs one issue ID or --none");
  if (rest[0] === "--none") {
    await publishOpenIssue(null, null, source);
    console.log("Published that no issue is open");
    return;
  }
  if (rest[0].startsWith("-")) throw new UsageError(`publish-open: unexpected ${rest[0]}`);
  const issue = await findIssue(await currentTracker(), rest[0]);
  const { root } = await currentProject();
  await publishOpenIssue(root, issue, source);
  console.log(`Published ${issue.id} as open in ${root}`);
}

async function published(args) {
  if (args.length) throw new UsageError("published takes no arguments");
  const { root, on } = await currentProject();
  const repo = await mainCheckout(root, on);
  console.log(JSON.stringify({ repo, checkout: root, ...(await readSharedContext(repo)) }));
}

async function announceChange(args) {
  if (args.length) throw new UsageError("announce-change takes no arguments");
  await touchChangedStamp();
}

function worktreeOptions(args) {
  const options = { id: null, branch: null, isNew: false, json: false };
  const valueAfter = (index) => {
    if (index + 1 >= args.length) throw new Error(`worktree: ${args[index]} needs a value`);
    return args[index + 1];
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--new") options.isNew = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--branch") options.branch = valueAfter(index++);
    else if (arg.startsWith("--") || options.id) throw new Error(`worktree: unexpected ${arg}`);
    else options.id = arg;
  }
  if (Boolean(options.id) === Boolean(options.branch))
    throw new Error("worktree needs an issue ID or --branch <branch>");
  if (options.id && options.isNew) throw new Error("worktree: --new goes with --branch; an issue decides it itself");
  return options;
}

async function worktree(args) {
  const options = worktreeOptions(args);
  const cwd = process.cwd();
  const { path, created } = options.id
    ? await openIssueWorktree({ cwd, tracker: await currentTracker(), id: options.id })
    : await openWorktree({ cwd, branch: options.branch, isNew: options.isNew });
  console.log(options.json ? JSON.stringify({ path, created }) : `cd ${path}`);
}

async function merge(args) {
  const option = ["--check", "--verified"].includes(args[0]) ? args[0] : null;
  const [id, ...rest] = option ? args.slice(1) : args;
  if (!id || rest.length || id.startsWith("-"))
    throw new UsageError(`merge ${option ? `${option} ` : ""}needs one issue ID`);
  const issue = await issueToWork(id);
  try {
    if (option === "--check") {
      const main = await checkMerge(issue, await currentProject());
      console.log(`${issue.branch} merges cleanly into ${main.branch}`);
      return;
    }
    const tracker = await currentTracker(),
      project = await currentProject();
    if (option === "--verified") {
      const { mainBranch, pushed } = await finishVerifiedMerge(issue, tracker, project);
      console.log(`Marked ${issue.id} done${pushed ? ` and pushed ${mainBranch}` : ""}`);
      return;
    }
    const { mainBranch, pushed, needsVerifying } = await mergeIssue(issue, tracker, project);
    if (needsVerifying) {
      console.log(
        `Merged ${issue.branch} into ${mainBranch}, which moved on since the branch was tested, so ${mainBranch} ` +
          `needs verifying: once it passes, run \`issues merge --verified ${issue.id}\` to mark ${issue.id} done` +
          ((await approvalSettings(project)).pushAfterMerge ? ` and push ${mainBranch}` : ""),
      );
      return;
    }
    console.log(
      `Merged ${issue.branch} into ${mainBranch}${pushed ? `, pushed ${mainBranch}` : ""} and marked ${issue.id} done`,
    );
  } catch (error) {
    throw error instanceof MergeRefusal ? new Refusal(error.message) : error;
  }
}

async function refusingChanges(change) {
  try {
    return await change();
  } catch (error) {
    throw error instanceof ChangeRefusal ? new Refusal(error.message) : error;
  }
}

async function status(args) {
  if (args.length !== 2 || args.some((arg) => arg.startsWith("-")))
    throw new UsageError("status needs an issue ID and a status");
  const [id, newStatus] = args;
  if (!STATUSES.includes(newStatus)) throw new UsageError(`status ${newStatus} isn't one of ${STATUSES.join(", ")}`);
  const issue = await refusingChanges(async () => setIssueStatus(await currentTracker(), id, newStatus));
  console.log(`Set ${issue.id} to ${newStatus}`);
}

async function priority(args) {
  if (args.length !== 2 || args.some((arg) => arg.startsWith("-")))
    throw new UsageError("priority needs an issue ID and a priority");
  const [id, priorityName] = args;
  const priorityValue = PRIORITY_NAMES.indexOf(priorityName);
  if (priorityValue < 0) throw new UsageError(`priority ${priorityName} isn't one of ${PRIORITY_NAMES.join(", ")}`);
  const issue = await refusingChanges(async () => setIssuePriority(await currentTracker(), id, priorityValue));
  console.log(`Set ${issue.id}'s priority to ${priorityName}`);
}

async function title(args) {
  const [id, newTitle] = args;
  if (args.length !== 2 || id.startsWith("-")) throw new UsageError("title needs an issue ID and a title, in quotes");
  const issue = await refusingChanges(async () => setIssueTitle(await currentTracker(), id, newTitle));
  console.log(`Set ${issue.id}'s title to ${newTitle}`);
}

async function start(args) {
  if (args.length !== 1 || args[0].startsWith("-")) throw new UsageError("start needs one issue ID");
  const issue = await refusingChanges(async () => startIssue(await currentTracker(), args[0]));
  console.log(`Started ${issue.id}`);
}

function editOptions(args) {
  const options = { id: null, bodyFile: null, readBodyHash: null };
  const flags = { "--body-file": "bodyFile", "--body-hash": "readBodyHash" };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (flags[arg]) {
      if (index + 1 >= args.length) throw new UsageError(`edit: ${arg} needs a value`);
      options[flags[arg]] = args[++index];
    } else if (arg.startsWith("-") || options.id) throw new UsageError(`edit: unexpected ${arg}`);
    else options.id = arg;
  }
  if (!options.id || !options.bodyFile) throw new UsageError("edit needs an issue ID and --body-file <file>");
  if (!options.readBodyHash) {
    throw new UsageError(
      "edit needs --body-hash <hash>, the bodyHash issues show --json printed, so it can refuse when the body changed since it was read",
    );
  }
  return options;
}

// The body in the file, or in standard input when the file is -, refusing one that can't be read or is empty.
async function readBody(bodyFile) {
  const readsStandardInput = bodyFile === "-";
  const source = readsStandardInput ? "standard input" : bodyFile;
  const body = await (readsStandardInput ? text(process.stdin) : readFile(bodyFile, "utf8")).catch(() => null);
  if (body === null) throw new Refusal(`${source}: can't be read`);
  if (!body.trim()) throw new Refusal(`${source}: is empty`);
  return body;
}

async function edit(args) {
  const { id, bodyFile, readBodyHash } = editOptions(args);
  const body = await readBody(bodyFile);
  const issue = await refusingChanges(async () => editIssueBody(await currentTracker(), id, { body, readBodyHash }));
  console.log(`Saved the body of ${issue.id}`);
}

function checkOptions(args) {
  const options = { id: null, keepUnchecked: [] };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--except") {
      const number = Number(args[++index]);
      if (!Number.isInteger(number) || number < 1)
        throw new UsageError("check: --except needs an item number, counting from 1");
      options.keepUnchecked.push(number);
    } else if (arg.startsWith("-") || options.id) throw new UsageError(`check: unexpected ${arg}`);
    else options.id = arg;
  }
  if (!options.id) throw new UsageError("check needs an issue ID");
  return options;
}

async function check(args) {
  const { id, keepUnchecked } = checkOptions(args);
  const { issue, checked, left } = await refusingChanges(async () => {
    try {
      return await checkIssueItems(await currentTracker(), id, { keepUnchecked });
    } catch (error) {
      throw error instanceof MissingItemRefusal ? new UsageError(`check: ${error.message}`) : error;
    }
  });
  const list = (items) => items.map((item) => `  - ${item}`);
  if (!checked.length) {
    console.log(`${issue.id} has no unchecked items to check; its body is unchanged`);
    return;
  }
  console.log(
    [`Checked in ${issue.id}:`, ...list(checked), ...(left.length ? ["Left unchecked:", ...list(left)] : [])].join(
      "\n",
    ),
  );
}

// An issue ID and the repeatable --add <value> and --remove <value> options.
function addRemoveOptions(command, value, args) {
  const options = { id: null, add: [], remove: [] };
  const flags = { "--add": "add", "--remove": "remove" };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (flags[arg]) {
      if (index + 1 >= args.length) throw new UsageError(`${command}: ${arg} needs <${value}>`);
      options[flags[arg]].push(args[++index]);
    } else if (arg.startsWith("-") || options.id) throw new UsageError(`${command}: unexpected ${arg}`);
    else options.id = arg;
  }
  if (!options.id || !(options.add.length || options.remove.length))
    throw new UsageError(`${command} needs an issue ID and at least one --add <${value}> or --remove <${value}>`);
  return options;
}

async function label(args) {
  const { id, add: addLabels, remove: removeLabels } = addRemoveOptions("label", "name", args);
  const issue = await refusingChanges(async () =>
    changeIssueLabels(await currentTracker(), id, { addLabels, removeLabels }),
  );
  const changes = [...addLabels.map((name) => `added ${name}`), ...removeLabels.map((name) => `removed ${name}`)];
  console.log(`${issue.id}: ${changes.join(", ")}`);
}

async function blockers(args) {
  const { id, add: addBlockers, remove: removeBlockers } = addRemoveOptions("blockers", "id", args);
  const issue = await refusingChanges(async () =>
    changeIssueBlockers(await currentTracker(), id, { addBlockers, removeBlockers }),
  );
  const changes = [
    ...addBlockers.map((blocker) => `added blocker ${blocker}`),
    ...removeBlockers.map((blocker) => `removed blocker ${blocker}`),
  ];
  console.log(`${issue.id}: ${changes.join(", ")}`);
}

function createOptions(args) {
  const options = {
    title: null,
    bodyFile: null,
    labels: [],
    assignToMe: false,
    blockedBy: [],
    scope: undefined,
    json: false,
  };
  const valueFlags = { "--title": "title", "--body-file": "bodyFile", "--scope": "scope" };
  const listFlags = { "--label": "labels", "--blocked-by": "blockedBy" };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--assign-me") options.assignToMe = true;
    else if (arg === "--json") options.json = true;
    else if (valueFlags[arg] || listFlags[arg]) {
      if (index + 1 >= args.length) throw new UsageError(`create: ${arg} needs a value`);
      const value = args[++index];
      if (valueFlags[arg]) options[valueFlags[arg]] = value;
      else options[listFlags[arg]].push(value);
    } else throw new UsageError(`create: unexpected ${arg}`);
  }
  if (!options.title?.trim() || !options.bodyFile)
    throw new UsageError("create needs --title <title> and --body-file <file>");
  return options;
}

async function create(args) {
  const { title, bodyFile, labels, assignToMe, blockedBy, scope, json } = createOptions(args);
  const body = await readBody(bodyFile);
  const created = await refusingChanges(async () =>
    createIssue(await currentTracker(), { title, body, labels, assignToMe, blockedBy, scope }),
  );
  console.log(json ? JSON.stringify(created) : created.id);
}

function commentOptions(args) {
  const options = { id: null, bodyFile: null };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--body-file") {
      if (index + 1 >= args.length) throw new UsageError("comment: --body-file needs a value");
      options.bodyFile = args[++index];
    } else if (arg.startsWith("-") || options.id) throw new UsageError(`comment: unexpected ${arg}`);
    else options.id = arg;
  }
  if (!options.id || !options.bodyFile) throw new UsageError("comment needs an issue ID and --body-file <file>");
  return options;
}

async function comment(args) {
  const { id, bodyFile } = commentOptions(args);
  const body = await readBody(bodyFile);
  const issue = await refusingChanges(async () => commentOnIssue(await currentTracker(), id, body));
  console.log(`Commented on ${issue.id}`);
}

async function tui(args) {
  if (args.length) throw new UsageError("tui takes no arguments");
  await runTui();
}

const COMMANDS = {
  tui,
  tracker,
  show,
  branch,
  setting,
  config: configCommand,
  auth,
  teams,
  context,
  search,
  scopes,
  list,
  "publish-scope": publishScopeCommand,
  "publish-open": publishOpen,
  published,
  "announce-change": announceChange,
  finish,
  cleanup,
  worktree,
  merge,
  status,
  priority,
  title,
  start,
  edit,
  check,
  label,
  blockers,
  create,
  comment,
};

const HELP_FLAGS = ["-h", "--help"];

const isInTerminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

export async function main([command = isInTerminal() ? "tui" : undefined, ...args]) {
  if (HELP_FLAGS.includes(command) || HELP_FLAGS.includes(args[0])) {
    console.log(USAGE);
    return 0;
  }
  const run = COMMANDS[command];
  if (!run) {
    if (command) console.error(`issues: unknown command: ${command}`);
    console.error(USAGE);
    return EXIT_USAGE;
  }
  try {
    return (await run(args)) ?? 0;
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : `issues: ${error.message}`);
    if (error.fix) console.error(error.fix);
    return error instanceof UsageError ? EXIT_USAGE : EXIT_FAILED;
  }
}
