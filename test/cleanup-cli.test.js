import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { cleanupLog, waitUntilDone } from "../cli/cleanup.js";
import { commitFile, createClonedRepository, git, temporaryFolder } from "./support/repository.js";
import { writeSettings } from "./support/settings.js";

const issuesCli = fileURLToPath(new URL("../bin/issues", import.meta.url));
const gitFolder = dirname(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim());
const BRANCH = "7-finish-it";

const issueNode = (fields) => ({
  number: 7,
  title: "Finish it",
  url: "https://github.com/owner/name/issues/7",
  body: "",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  closedAt: "2026-01-02T00:00:00Z",
  state: "CLOSED",
  stateReason: "COMPLETED",
  milestone: null,
  labels: { nodes: [] },
  assignees: { nodes: [] },
  blockedBy: { nodes: [] },
  closedByPullRequestsReferences: { nodes: [] },
  ...fields,
});

function script(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

// A clone whose issue #7 has a worktree on its branch with one commit, merged into main unless `merged` is false. gh
// and claude are fakes: gh knows only issue #7 and `pullRequest`, and claude lists `sessions`, or `laterSessions`
// from its second listing on, and records the sessions it removes.
function finishedIssue(t, options = {}) {
  const { issue = {}, merged = true, branch = BRANCH, claude = true } = options;
  const folder = temporaryFolder(t);
  const { clone: repository, origin } = createClonedRepository(folder);
  writeSettings({ repos: { [repository]: { tracker: "github", repo: "owner/name" } } });
  const worktree = join(folder, "worktree");
  git(repository, "worktree", "add", "-q", "-b", branch, worktree);
  commitFile(worktree, "change", "work\n");
  git(worktree, "push", "-q", "origin", branch);
  if (merged) git(repository, "merge", "-q", "--no-ff", "-m", "merge", branch);

  const bin = join(folder, "bin");
  mkdirSync(bin);
  const node = issueNode(issue);
  const page = { pageInfo: { hasNextPage: false }, nodes: [node] };
  writeFileSync(join(bin, "issue.json"), JSON.stringify({ data: { repository: { issue: node, issues: page } } }));
  const none = JSON.stringify({ data: { repository: { issue: null } } });
  script(
    join(bin, "gh"),
    `case "$*" in
  *"issue(number"*number=7*|*"issues(states"*) cat '${bin}/issue.json' ;;
  *"issue(number"*) echo '${none}' ;;
  "pr view"*) [ -f '${bin}/pull-request.json' ] && cat '${bin}/pull-request.json' ;;
  *) exit 1 ;;
esac`,
  );
  const describe = (value) => (typeof value === "function" ? value({ worktree, repository }) : value);
  const pullRequest = describe(options.pullRequest);
  if (pullRequest) writeFileSync(join(bin, "pull-request.json"), JSON.stringify(pullRequest));
  const sessions = describe(options.sessions) ?? [];
  writeFileSync(join(bin, "sessions.json"), JSON.stringify(sessions));
  writeFileSync(join(bin, "later.json"), JSON.stringify(describe(options.laterSessions) ?? sessions));
  if (claude) {
    script(
      join(bin, "claude"),
      claude === "broken"
        ? "echo 'error: no service' >&2; exit 1"
        : `cd '${bin}'
case "$1" in
  agents) if [ -f listed ]; then cat later.json; else touch listed; cat sessions.json; fi ;;
  rm) echo "$2" >> removed ;;
esac`,
    );
  }

  const run = (args, { cwd = repository, session } = {}) => {
    const env = {
      ...process.env,
      PATH: [bin, dirname(process.execPath), gitFolder, "/usr/bin", "/bin"].join(":"),
      CLAUDE_CODE_SESSION_ID: session,
    };
    if (!session) delete env.CLAUDE_CODE_SESSION_ID;
    return spawnSync(process.execPath, [issuesCli, "cleanup", ...args], { cwd, encoding: "utf8", env });
  };
  const hasBranch = () => git(repository, "branch", "--list", branch) !== "";
  return {
    repository,
    worktree,
    origin,
    run,
    hasBranch,
    isIntact: () => existsSync(join(worktree, "change")) && hasBranch() && !existsSync(join(bin, "removed")),
    removedSessions: () =>
      existsSync(join(bin, "removed")) ? readFileSync(join(bin, "removed"), "utf8").trim().split("\n") : [],
  };
}

const background = (cwd, state, id = "a1") => ({ id, sessionId: `${id}-full`, cwd, kind: "background", state });
const interactive = (cwd) => ({ pid: 5, sessionId: "terminal", cwd, kind: "interactive", status: "idle" });

function assertRefused(cleanup, args, reason, options) {
  const result = cleanup.run(args, options);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, reason);
  assert.ok(cleanup.isIntact());
}

async function until(condition) {
  for (let tries = 0; tries < 200; tries++) {
    if (condition()) return;
    await sleep(50);
  }
  assert.fail(`timed out; the log says:\n${existsSync(cleanupLog()) ? readFileSync(cleanupLog(), "utf8") : "nothing"}`);
}

test("cleanup removes the worktree, the local branch and the finished sessions in it, from any checkout", (t) => {
  for (const from of ["repository", "worktree"]) {
    const cleanup = finishedIssue(t, {
      sessions: ({ worktree, repository }) => [
        background(worktree, "done", "a1"),
        background(join(worktree, "src"), "stopped", "b2"),
        background(repository, "done", "c3"),
        background(`${worktree}-other`, "working", "d4"),
        interactive(repository),
      ],
    });
    const result = cleanup.run(["#7"], { cwd: cleanup[from] });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!existsSync(cleanup.worktree));
    assert.ok(!cleanup.hasBranch());
    assert.deepEqual(cleanup.removedSessions(), ["a1", "b2"]);
    assert.match(result.stdout, /removed worktree .*\n.*removed branch 7-finish-it\n.*session a1\n.*session b2/);
    assert.equal(git(cleanup.origin, "branch", "--list", BRANCH).trim(), BRANCH);
  }
});

test("cleanup refuses an issue that isn't done", (t) => {
  assertRefused(finishedIssue(t, { issue: { state: "OPEN", stateReason: null } }), ["#7"], /#7 is Todo, not Done/);
  assertRefused(finishedIssue(t, { issue: { stateReason: "NOT_PLANNED" } }), ["#7"], /#7 is Canceled, not Done/);
});

test("cleanup refuses uncommitted and untracked files, even when git is set to hide untracked ones", (t) => {
  const edited = finishedIssue(t);
  writeFileSync(join(edited.worktree, "change"), "unsaved\n");
  assertRefused(edited, ["#7"], /uncommitted or untracked files/);
  const added = finishedIssue(t);
  git(added.repository, "config", "status.showUntrackedFiles", "no");
  writeFileSync(join(added.worktree, "draft"), "unsaved\n");
  assertRefused(added, ["#7"], /uncommitted or untracked files/);
});

const pullRequestFor =
  (fields) =>
  ({ worktree }) => ({
    state: "MERGED",
    url: "https://github.com/owner/name/pull/9",
    headRefOid: git(worktree, "rev-parse", "HEAD"),
    baseRefName: "main",
    ...fields,
  });

test("cleanup accepts a branch whose pull request was squash-merged", (t) => {
  const cleanup = finishedIssue(t, { merged: false, pullRequest: pullRequestFor() });
  const result = cleanup.run(["#7"]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(cleanup.worktree) && !cleanup.hasBranch());
});

test("cleanup refuses a branch main doesn't have", (t) => {
  assertRefused(finishedIssue(t, { merged: false }), ["#7"], /7-finish-it isn't merged into main\./);
  const refusals = [
    [{ state: "OPEN" }, /its pull request is still open/],
    [{ headRefOid: "0".repeat(40) }, /has commits its merged pull request doesn't/],
    [{ baseRefName: "other" }, /was merged into other, not main/],
  ];
  for (const [fields, reason] of refusals)
    assertRefused(finishedIssue(t, { merged: false, pullRequest: pullRequestFor(fields) }), ["#7"], reason);
});

test("cleanup refuses while another session is using the worktree", (t) => {
  const refusals = [
    [(folder) => background(folder, "working"), /session a1 is working/],
    [(folder) => background(folder, "blocked"), /session a1 is blocked/],
    [(folder) => background(folder, undefined), /session a1 is running/],
    [interactive, /Interactive Claude session process 5/],
  ];
  for (const [session, reason] of refusals) {
    const cleanup = finishedIssue(t, { sessions: ({ worktree }) => [session(join(worktree, "src"))] });
    assertRefused(cleanup, ["#7"], reason);
  }
});

test("cleanup works without Claude Code, and refuses when its sessions can't be listed", (t) => {
  const without = finishedIssue(t, { claude: false });
  const result = without.run(["#7"]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(without.worktree) && !without.hasBranch());
  assertRefused(finishedIssue(t, { claude: "broken" }), ["#7"], /Couldn't list Claude's sessions: no service/);
});

test("a background session's own cleanup follows once it's done", async (t) => {
  const cleanup = finishedIssue(t, {
    sessions: ({ worktree }) => [background(worktree, "working")],
    laterSessions: ({ worktree }) => [background(worktree, "done")],
  });
  const result = cleanup.run(["#7"], { cwd: cleanup.worktree, session: "a1-full" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /will be cleaned up once this session is done/);
  await until(() => cleanup.removedSessions().length);
  assert.ok(!existsSync(cleanup.worktree) && !cleanup.hasBranch());
  assert.deepEqual(cleanup.removedSessions(), ["a1"]);
});

test("a background session's own cleanup gives up when a check no longer passes", async (t) => {
  const cleanup = finishedIssue(t, {
    sessions: ({ worktree }) => [background(worktree, "working")],
    laterSessions: ({ worktree }) => [background(worktree, "done"), background(worktree, "working", "late")],
  });
  assert.equal(cleanup.run(["#7"], { cwd: cleanup.worktree, session: "a1-full" }).status, 0);
  await until(() => readFileSync(cleanupLog(), "utf8").includes("session late is working"));
  assert.ok(cleanup.isIntact());
});

test("a background session's own cleanup is refused at once when a check fails", (t) => {
  const cleanup = finishedIssue(t, { merged: false, sessions: ({ worktree }) => [background(worktree, "working")] });
  assertRefused(cleanup, ["#7"], /isn't merged/, { cwd: cleanup.worktree, session: "a1-full" });
});

test("a session in the worktree that can't be waited for is refused", (t) => {
  const own = finishedIssue(t, { sessions: ({ worktree }) => [interactive(worktree)] });
  assertRefused(own, ["#7"], /This interactive Claude session runs in the worktree/, { session: "terminal" });
  const unlisted = finishedIssue(t);
  assertRefused(unlisted, ["#7"], /doesn't list it/, { cwd: unlisted.worktree, session: "unlisted" });
});

test("waiting for a session ends when it's done, and gives up at the limit", async () => {
  const waitFor = async (states) => {
    let time = 0;
    let listings = 0;
    const claude = {
      list: async () => {
        const state = states[Math.min(listings++, states.length - 1)];
        if (state === "error") throw new Error("no service");
        return [background("/work", state)];
      },
    };
    const wait = async (ms) => (time += ms);
    return waitUntilDone("a1-full", "/", { claude, wait, now: () => time, limit: 60_000 });
  };
  assert.equal(await waitFor(["working", "error", "blocked", "done"]), true);
  assert.equal(await waitFor(["working"]), false);
  assert.equal(await waitFor(["stopped"]), false);
});

test("cleanup --check answers as cleanup would, and changes nothing", (t) => {
  const finished = finishedIssue(t, { sessions: ({ worktree }) => [background(worktree, "done")] });
  const result = finished.run(["--check", "#7"]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(finished.isIntact());
  const own = finishedIssue(t, { sessions: ({ worktree }) => [background(worktree, "working")] });
  assert.equal(own.run(["#7", "--check"], { session: "a1-full" }).status, 0);
  assert.ok(own.isIntact());
  assertRefused(finishedIssue(t, { merged: false }), ["--check", "#7"], /isn't merged/);
});

test("cleanup never removes the main checkout or a worktree on another branch", (t) => {
  const other = finishedIssue(t, { branch: "7-something-else" });
  assertRefused(other, ["#7"], /#7 has no worktree/);
  const main = finishedIssue(t);
  git(main.repository, "worktree", "remove", main.worktree);
  git(main.repository, "switch", "-q", BRANCH);
  const result = main.run(["#7"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /checked out in the main checkout, which is never removed/);
  assert.ok(existsSync(join(main.repository, "change")));
});

test("cleanup refuses a worktree git can't remove safely", (t) => {
  const locked = finishedIssue(t);
  git(locked.repository, "worktree", "lock", locked.worktree);
  assertRefused(locked, ["#7"], /locked/);
  const nesting = finishedIssue(t);
  writeFileSync(join(nesting.repository, ".git/info/exclude"), "nested/\n");
  git(nesting.repository, "worktree", "add", "-q", "-b", "other", join(nesting.worktree, "nested"));
  assertRefused(nesting, ["#7"], /Another checkout is inside it/);
});

test("cleanup --list prints the worktrees on an issue's branch, and whether each can be cleaned up", (t) => {
  const cleanup = finishedIssue(t);
  git(cleanup.repository, "worktree", "add", "-q", "-b", "unrelated", join(cleanup.worktree, "../unrelated"));
  const listed = () => {
    const result = cleanup.run(["--list", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const entry = {
    issue: { id: "#7", title: "Finish it", status: "done" },
    path: cleanup.worktree,
    branch: BRANCH,
    canCleanUp: true,
    problems: [],
  };
  assert.deepEqual(listed(), [entry]);
  writeFileSync(join(cleanup.worktree, "draft"), "unsaved\n");
  const problems = ["The worktree has uncommitted or untracked files."];
  assert.deepEqual(listed(), [{ ...entry, canCleanUp: false, problems }]);
});

test("cleanup finds the worktree on the branch of the issue's pull request", (t) => {
  const pullRequest = {
    number: 9,
    title: "Work",
    url: "https://github.com/owner/name/pull/9",
    state: "MERGED",
    isDraft: false,
    headRefName: "renamed-work",
    repository: { nameWithOwner: "owner/name" },
  };
  const issue = { closedByPullRequestsReferences: { nodes: [pullRequest] } };
  const cleanup = finishedIssue(t, { issue, branch: "renamed-work" });
  assert.deepEqual(
    JSON.parse(cleanup.run(["--list", "--json"]).stdout).map((each) => [each.issue.id, each.branch]),
    [["#7", "renamed-work"]],
  );
  assert.equal(cleanup.run(["#7"]).status, 0);
  assert.ok(!existsSync(cleanup.worktree));
});
