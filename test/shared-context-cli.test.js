import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { useTracker } from "./support/tracker.js";
import { createRepository, git, temporaryFolder } from "./support/repository.js";

const { main } = await import("../cli/main.js");

const contextFolder = join(homedir(), ".config/issues");
const startingFolder = process.cwd();
afterEach(() => process.chdir(startingFolder));

const SCOPES = [
  { id: "mine", label: "My issues" },
  { id: "project:p1", label: "Website", group: "Core Projects", url: "https://l/p1", milestones: [] },
];

const ISSUE = { id: "CORE-7", title: "Fix it", url: "https://l/CORE-7" };

// A repository with a linked worktree, tracked by a Linear stand-in with SCOPES unless `scopes` is null, holding
// ISSUE; the shared context starts empty. Runs in the worktree.
function trackedWorktree(t, { scopes = SCOPES } = {}) {
  rmSync(contextFolder, { recursive: true, force: true });
  t.after(() => rmSync(contextFolder, { recursive: true, force: true }));
  useTracker(t, {
    kind: "linear",
    name: "Linear",
    team: "CORE",
    scopes: scopes ?? undefined,
    get: async (id) => (id === ISSUE.id ? ISSUE : null),
  });
  const folder = temporaryFolder(t);
  const repository = createRepository(folder);
  const worktree = join(folder, "feature");
  git(repository, "worktree", "add", "-q", "-b", "feature", worktree);
  process.chdir(worktree);
  return { repository, worktree };
}

async function run(t, ...args) {
  const out = [],
    err = [];
  t.mock.method(console, "log", (line) => out.push(line));
  t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(args);
  t.mock.restoreAll();
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function published(t) {
  const result = await run(t, "published");
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out);
}

test("published prints nulls for a checkout nothing is published for", async (t) => {
  const { repository, worktree } = trackedWorktree(t);

  assert.deepEqual(await published(t), { repo: repository, checkout: worktree, scope: null, open: null });
});

test("publish-scope publishes a scope for the main checkout, which published prints from a worktree", async (t) => {
  const { repository } = trackedWorktree(t);

  const result = await run(t, "publish-scope", "project:p1", "--source", "a test client");

  assert.equal(result.code, 0, result.err);
  assert.deepEqual((await published(t)).scope, {
    source: "a test client",
    repo: repository,
    tracker: "linear",
    team: "CORE",
    scope: {
      id: "project:p1",
      kind: "project",
      label: "Website",
      project: { name: "Website", url: "https://l/p1" },
      milestone: null,
    },
  });
});

test("publish-scope refuses a scope the tracker doesn't have, publishing nothing", async (t) => {
  trackedWorktree(t);

  const result = await run(t, "publish-scope", "project:nope");

  assert.equal(result.code, 1);
  assert.match(result.err, /project:nope: no such scope/);
  assert.equal((await published(t)).scope, null);
});

test("publish-scope publishes nothing for a tracker with one list", async (t) => {
  trackedWorktree(t, { scopes: null });

  const result = await run(t, "publish-scope");

  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /no scope to publish/);
  assert.equal((await published(t)).scope, null);
});

test("publish-open publishes the issue open in this checkout, and --none that none is", async (t) => {
  const { worktree } = trackedWorktree(t);

  assert.equal((await run(t, "publish-open", ISSUE.id)).code, 0);
  assert.deepEqual((await published(t)).open, {
    root: worktree,
    id: ISSUE.id,
    title: ISSUE.title,
    link: ISSUE.url,
  });

  assert.equal((await run(t, "publish-open", "--none", "--source", "a test client")).code, 0);
  assert.deepEqual((await published(t)).open, { source: "a test client", root: null });
});

test("publish-open refuses an issue the tracker doesn't have", async (t) => {
  trackedWorktree(t);

  const result = await run(t, "publish-open", "CORE-404");

  assert.equal(result.code, 1);
  assert.match(result.err, /CORE-404: not found/);
  assert.equal((await published(t)).open, null);
});

test("announce-change touches the changed stamp clients watch", async (t) => {
  trackedWorktree(t);

  assert.equal((await run(t, "announce-change")).code, 0);

  assert.equal(existsSync(join(contextFolder, "changed")), true);
});
