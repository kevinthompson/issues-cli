import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRepository, git, temporaryFolder } from "../support/repository.js";
import { defaults, stubHost } from "../support/host.js";
import { writeSettings } from "../support/settings.js";
import { useTracker } from "../support/tracker.js";
import { issue } from "../support/tui.js";

const { checkTracker, cleanUpLeftover, hasTracker, inspectLeftover, listLeftovers, openWorktree, publishOpenIssue } =
  await import("../../cli/tui/tracker.js");

function repositoryWithOrigin(t, origin) {
  const root = createRepository(temporaryFolder(t));
  if (origin) git(root, "remote", "add", "origin", origin);
  return root;
}

// Every tracker's tool is there and logged in.
const acceptCredentials = (t) =>
  stubHost(t, {
    exec: async (command, ...rest) =>
      command === "gh" ? { code: 0, stdout: "", stderr: "" } : defaults.exec(command, ...rest),
  });

const NOT_ON_GITHUB = { message: "This repository's origin isn't on GitHub", details: /`origin` remote/ };

for (const origin of [
  "https://github.com/owner/name.git",
  "https://github.com/owner/name",
  "git@github.com:owner/name.git",
  "git@github.com:owner/name",
  "ssh://git@github.com/owner/name.git",
  "ssh://git@github.com/owner/name",
]) {
  test(`GitHub Issues accepts the origin ${origin}`, (t) => {
    acceptCredentials(t);
    return checkTracker(repositoryWithOrigin(t, origin), "github");
  });
}

for (const origin of [
  null,
  "https://gitlab.com/owner/name.git",
  "https://notgithub.com/owner/name.git",
  "git@notgithub.com:owner/name.git",
  "https://github.com.example.com/owner/name.git",
  "https://example.com/github.com/owner/name.git",
]) {
  test(`GitHub Issues rejects ${origin ? `the origin ${origin}` : "a repository without an origin"}`, (t) => {
    acceptCredentials(t);
    return assert.rejects(checkTracker(repositoryWithOrigin(t, origin), "github"), NOT_ON_GITHUB);
  });
}

test("a missing Linear key is refused with how to fix it", (t) =>
  assert.rejects(checkTracker(repositoryWithOrigin(t, null), "linear"), {
    message: /No Linear API key/,
    details: /Create a personal API key/,
  }));

test("a tracker chosen by another process while the TUI runs is noticed", async (t) => {
  const root = createRepository(temporaryFolder(t));
  writeSettings({ repos: {} });
  assert.equal(await hasTracker(root), false);
  writeSettings({ repos: { [root]: { tracker: "beads" } } });
  assert.equal(await hasTracker(root), true);
});

test("starting an issue marks it in progress and sets up its worktree without printing anything", async (t) => {
  const root = createRepository(temporaryFolder(t));
  writeSettings({ repos: { [root]: { tracker: "beads", worktreeSetup: "echo noise; echo noise >&2; touch ready" } } });
  const started = [];
  const found = issue("#7", { branch: "7-search" });
  useTracker(t, { writable: true, get: async () => found, start: async ({ id }) => started.push(id) });
  const printed = t.mock.method(console, "error", () => {});
  const { path } = await openWorktree(root, "#7");
  assert.deepEqual(started, ["#7"]);
  assert.ok(existsSync(join(path, "ready")));
  assert.equal(printed.mock.callCount(), 0);
});

test("an issue that's still blocked isn't started", async (t) => {
  const root = createRepository(temporaryFolder(t));
  useTracker(t, { writable: true, get: async () => issue("#7", { branch: "7-search", blockedBy: ["#6"] }) });
  await assert.rejects(openWorktree(root, "#7"), { message: "blocked by #6" });
});

test("publishing an issue again replaces what another panel published since", async () => {
  const published = join(homedir(), ".config/issues/open.json");
  const open = { root: "/web", issue: { id: "#1", title: "Search", url: "https://example.com/1" } };
  await publishOpenIssue(open);
  const ours = readFileSync(published, "utf8");
  assert.deepEqual(JSON.parse(ours), {
    source: "the issues TUI",
    root: "/web",
    id: "#1",
    title: "Search",
    link: "https://example.com/1",
  });
  writeFileSync(published, JSON.stringify({ root: "/api" }));
  await publishOpenIssue(open);
  assert.equal(readFileSync(published, "utf8"), ours);
});

// Puts a claude that lists no sessions first on the PATH.
function useClaudeWithoutSessions(t, folder) {
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '[]'\n");
  chmodSync(join(bin, "claude"), 0o755);
  const { PATH } = process.env;
  process.env.PATH = `${bin}:${PATH}`;
  t.after(() => (process.env.PATH = PATH));
}

test("only finished issues' worktrees are leftovers, and nothing is removed that wasn't agreed to", async (t) => {
  const folder = temporaryFolder(t);
  const root = createRepository(folder);
  useClaudeWithoutSessions(t, folder);
  const issues = [
    issue("#7", { branch: "7-done", status: "done" }),
    issue("#8", { branch: "8-open", status: "in-progress" }),
  ];
  for (const { branch } of issues) git(root, "worktree", "add", "-q", "-b", branch, join(folder, branch));
  const get = async (id) => issues.find((each) => each.id === id) ?? null;
  useTracker(t, { kind: "github", repo: "owner/name", get, list: async () => issues });

  const [found, ...others] = await listLeftovers(root);
  assert.deepEqual(others, []);
  const removals = [`worktree ${join(folder, "7-done")}`, "branch 7-done"];
  assert.deepEqual([found.issue.id, found.removals, found.problems], ["#7", removals, []]);
  assert.deepEqual((await inspectLeftover(root, "#8")).problems, ["#8 is In progress, not Done."]);

  const outcome = await cleanUpLeftover(root, "#7", [...removals, "Claude session a1"]);
  assert.deepEqual(outcome.removed, []);
  assert.match(outcome.problems[0], /has changed/);
  assert.ok(existsSync(join(folder, "7-done")));
});
