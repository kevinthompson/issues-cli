import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { createRepository, temporaryFolder } from "./support/repository.js";
import { readSettings, removeSettingsFiles, writeSettings } from "./support/settings.js";
import { forgetLookups } from "../core/lookups.js";
import { settingsPath } from "../core/trackers/setting.js";
import { main } from "../cli/main.js";

const startingFolder = process.cwd();
const VIEW_URL = "https://linear.app/acme/view/checkout-bugs-a8875271fcf5";

beforeEach(() => {
  forgetLookups();
  removeSettingsFiles();
});
afterEach(() => process.chdir(startingFolder));

// A repository to run in, with `entry` as its entry in issues.json when given, and `topLevel` beside repos.
function repositoryWith(t, entry, topLevel = {}) {
  const repository = createRepository(temporaryFolder(t));
  writeSettings({ ...topLevel, repos: entry ? { [repository]: entry } : {} });
  process.chdir(repository);
  return repository;
}

async function run(t, args) {
  forgetLookups();
  const out = [],
    err = [];
  t.mock.method(console, "log", (line) => out.push(line));
  t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(args);
  t.mock.restoreAll();
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const entryOf = (repository) => readSettings().repos[repository];
const settingsText = () => readFileSync(settingsPath(), "utf8");

for (const [args, expected] of [
  [["linear", "WEB"], { tracker: "linear", team: "WEB" }],
  [["github"], { tracker: "github" }],
  [["github", "owner/name"], { tracker: "github", repo: "owner/name" }],
  [["beads"], { tracker: "beads" }],
]) {
  test(`config tracker ${args.join(" ")} saves that tracker and keeps the entry's other keys`, async (t) => {
    const repository = repositoryWith(t, { tracker: "linear", team: "OLD", worktreeSetup: "npm install" });
    const result = await run(t, ["config", "tracker", ...args]);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(entryOf(repository), { ...expected, worktreeSetup: "npm install" });
  });
}

test("config tracker linear without a team is refused with the usage status", async (t) => {
  repositoryWith(t, null);
  const before = settingsText();
  const result = await run(t, ["config", "tracker", "linear"]);
  assert.equal(result.code, 2);
  assert.equal(settingsText(), before);
});

for (const [key, value, saved] of [
  ["approval", "auto", "auto"],
  ["onApproval", "pull-request", "pull-request"],
  ["waitForChecks", "true", true],
  ["pushAfterMerge", "false", false],
  ["worktreeSetup", "npm install", "npm install"],
  ["worktreeFolder", "~/worktrees", "~/worktrees"],
  ["startCommand", "agent <issueId>", "agent <issueId>"],
]) {
  test(`config set and clear ${key} change only the repository's entry`, async (t) => {
    const repository = repositoryWith(t, { tracker: "beads" });
    assert.equal((await run(t, ["config", "set", key, value])).code, 0);
    assert.deepEqual(entryOf(repository), { tracker: "beads", [key]: saved });
    assert.equal(readSettings()[key], undefined);
    assert.equal((await run(t, ["config", "clear", key])).code, 0);
    assert.deepEqual(entryOf(repository), { tracker: "beads" });
  });
}

for (const [key, value, saved] of [
  ["approval", "auto", "auto"],
  ["onApproval", "merge", "merge"],
  ["waitForChecks", "true", true],
  ["pushAfterMerge", "true", true],
  ["worktreeFolder", "~/worktrees", "~/worktrees"],
  ["startCommand", "agent <issueId>", "agent <issueId>"],
]) {
  test(`config set and clear ${key} --all change only the top level`, async (t) => {
    const repository = repositoryWith(t, { tracker: "beads" });
    assert.equal((await run(t, ["config", "set", key, value, "--all"])).code, 0);
    assert.equal(readSettings()[key], saved);
    assert.deepEqual(entryOf(repository), { tracker: "beads" });
    assert.equal((await run(t, ["config", "clear", key, "--all"])).code, 0);
    assert.equal(readSettings()[key], undefined);
  });
}

test("setting startCommand prints the entry's, else the top level's, else the default", async (t) => {
  const settingFor = async (entry, topLevel) => {
    repositoryWith(t, { tracker: "beads", ...entry }, topLevel);
    return (await run(t, ["setting", "startCommand"])).out;
  };
  assert.equal(await settingFor({ startCommand: "entry" }, { startCommand: "top" }), "entry");
  assert.equal(await settingFor({}, { startCommand: "top" }), "top");
  assert.equal(await settingFor({}, {}), 'claude "/issues:work <issueId>"');
});

test("config set replaces a retired merge with what it means, keeping its meaning", async (t) => {
  const repository = repositoryWith(t, { tracker: "beads", merge: "auto" });
  assert.equal((await run(t, ["config", "set", "waitForChecks", "true"])).code, 0);
  assert.deepEqual(entryOf(repository), {
    tracker: "beads",
    approval: "auto",
    onApproval: "merge",
    waitForChecks: true,
  });
});

for (const args of [
  ["set", "approval", "sometimes"],
  ["set", "onApproval", "push"],
  ["set", "waitForChecks", "yes"],
  ["set", "pushAfterMerge", "1", "--all"],
]) {
  test(`config ${args.join(" ")} is refused without changing issues.json`, async (t) => {
    repositoryWith(t, { tracker: "beads" }, { approval: "ask" });
    const before = settingsText();
    const result = await run(t, ["config", ...args]);
    assert.equal(result.code, 1);
    assert.match(result.err, new RegExp(`needs an? ${args[1]} of`));
    assert.equal(settingsText(), before);
  });
}

test("config set refuses a repository without an entry, changing nothing", async (t) => {
  repositoryWith(t, null);
  const before = settingsText();
  const result = await run(t, ["config", "set", "approval", "auto"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /choose its tracker first/);
  assert.equal(settingsText(), before);
});

test("config set worktreeSetup --all is refused, since it's set per repository", async (t) => {
  repositoryWith(t, { tracker: "beads" });
  const before = settingsText();
  assert.equal((await run(t, ["config", "set", "worktreeSetup", "npm ci", "--all"])).code, 2);
  assert.equal(settingsText(), before);
});

test("config view add, views and view remove manage a Linear entry's views", async (t) => {
  const repository = repositoryWith(t, { tracker: "linear", team: "WEB" });
  assert.equal((await run(t, ["config", "view", "add", "Checkout bugs", VIEW_URL])).code, 0);
  assert.deepEqual(entryOf(repository).views, { "Checkout bugs": VIEW_URL });

  assert.equal((await run(t, ["config", "view", "add", "Bugs", VIEW_URL])).code, 0);
  assert.deepEqual(entryOf(repository).views, { Bugs: VIEW_URL }, "the same URL is renamed, not listed twice");

  assert.equal((await run(t, ["config", "views"])).out, `Bugs\t${VIEW_URL}`);
  assert.deepEqual(JSON.parse((await run(t, ["config", "views", "--json"])).out), { Bugs: VIEW_URL });

  assert.equal((await run(t, ["config", "view", "remove", "Bugs"])).code, 0);
  assert.deepEqual(entryOf(repository), { tracker: "linear", team: "WEB" });
});

for (const args of [["view", "add", "Bugs", VIEW_URL], ["view", "remove", "Bugs"], ["views"]]) {
  test(`config ${args.slice(0, 2).join(" ")} refuses a tracker that isn't Linear, changing nothing`, async (t) => {
    repositoryWith(t, { tracker: "github", views: { Bugs: VIEW_URL } });
    const before = settingsText();
    const result = await run(t, ["config", ...args]);
    assert.equal(result.code, 1);
    assert.match(result.err, /Saved views are Linear's/);
    assert.equal(settingsText(), before);
  });
}

for (const [args, problem] of [
  [["view", "add", "Bugs", "https://example.com/view/bugs"], /linear\.app/],
  [["view", "remove", "Missing"], /no view named Missing; its views are Bugs/],
]) {
  test(`config ${args.slice(0, 2).join(" ")} refuses ${args[3] ?? args[2]}, changing nothing`, async (t) => {
    repositoryWith(t, { tracker: "linear", team: "WEB", views: { Bugs: VIEW_URL } });
    const before = settingsText();
    const result = await run(t, ["config", ...args]);
    assert.equal(result.code, 1);
    assert.match(result.err, problem);
    assert.equal(settingsText(), before);
  });
}

test("config show prints each setting with where it comes from, and --json the same", async (t) => {
  const repository = repositoryWith(
    t,
    { tracker: "linear", team: "WEB", approval: "auto", views: { Bugs: VIEW_URL } },
    { waitForChecks: true },
  );
  const json = JSON.parse((await run(t, ["config", "show", "--json"])).out);
  assert.equal(json.repository, repository);
  assert.deepEqual(json.settings, {
    tracker: { value: "linear", source: "entry" },
    team: { value: "WEB", source: "entry" },
    repo: { value: null, source: "default" },
    approval: { value: "auto", source: "entry" },
    onApproval: { value: "merge", source: "default" },
    waitForChecks: { value: true, source: "top level" },
    pushAfterMerge: { value: false, source: "default" },
    worktreeSetup: { value: null, source: "default" },
    worktreeFolder: { value: "~/.local/share/issues/worktrees", source: "default" },
    startCommand: { value: 'claude "/issues:work <issueId>"', source: "default" },
    views: { value: { Bugs: VIEW_URL }, source: "entry" },
  });

  const text = (await run(t, ["config"])).out;
  for (const line of [
    "tracker: linear (entry)",
    "approval: auto (entry)",
    "waitForChecks: true (top level)",
    "worktreeSetup: none (default)",
    `  Bugs: ${VIEW_URL}`,
  ])
    assert.ok(text.split("\n").includes(line), `${line} in:\n${text}`);
});

test("--help lists the config commands", async (t) => {
  const result = await run(t, ["config", "--help"]);
  for (const command of [
    "config [show]",
    "config tracker",
    "config set",
    "config clear",
    "config views",
    "config view add",
    "config view remove",
  ])
    assert.match(result.out, new RegExp(`^ {2}${command.replace(/[[\]]/g, "\\$&")}`, "m"));
});
