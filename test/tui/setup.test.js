import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPanel } from "../../cli/tui/panel.js";
import * as realTracker from "../../cli/tui/tracker.js";
import { issue, plain } from "../support/tui.js";

const failure = (message, fields) => Object.assign(new Error(message), fields);
const settled = () => new Promise(setImmediate);

// Opens the panel in /web, which has no tracker until one is saved.
async function openSetup(overrides = {}) {
  const trackers = { ...overrides.trackers };
  const calls = [];
  let screen = "";
  let focusedFolder = null;
  const tracker = {
    repositoryAt: async (folder) => ({ root: folder, commonFolder: `${folder}/.git`, name: folder.slice(1) }),
    trackerKind: async (root) => trackers[root] ?? null,
    listLeftovers: async () => [],
    listIssues: async (root) => {
      if (!trackers[root]) throw new Error("this repository has no tracker");
      return { issues: [issue("#1", { title: `From ${root} in ${trackers[root]}` })], prioritized: true };
    },
    hasTracker: async (root) => Boolean(trackers[root]),
    checkTracker: async () => {},
    listTeams: async () => [
      { key: "DES", name: "Design" },
      { key: "ENG", name: "Engineering" },
    ],
    createBeadsDatabase: async (root) => calls.push(["create", root]),
    saveTracker: async (root, kind, team) => {
      calls.push(["save", root, kind, team]);
      trackers[root] = kind;
    },
    lastChange: async () => 0,
    publishOpenIssue: async () => {},
    ...overrides.tracker,
  };
  const adapter = { isShowing: async () => true, folderToFollow: async () => focusedFolder };
  const draw = (lines) => (screen = plain(lines));
  let time = 0;
  const panel = createPanel({
    tracker,
    adapter,
    agents: { agentsByBranch: async () => new Map() },
    folder: "/web",
    command: "agent",
    draw,
    quit() {},
    now: () => time,
  });
  panel.resize({ columns: 40, rows: 30 });
  await panel.start();
  return {
    panel,
    calls,
    trackers,
    screen: () => screen,
    focus: (folder) => (focusedFolder = folder),
    waitAMinute: () => (time += 60_000),
    pressAll: async (...keys) => {
      for (const key of keys) await panel.press(key);
    },
    clickOn: (text) => panel.click(screen.split("\n").findIndex((line) => line.includes(text))),
  };
}

const missingDatabase = async () => {
  throw failure("This repository has no Beads database", { needsDatabase: true });
};

test("a repository without a tracker offers the trackers instead of an error", async () => {
  const { screen } = await openSetup();
  assert.match(screen(), /web has no issue tracker/);
  assert.match(screen(), /Linear *\n.*GitHub Issues *\n.*Beads/);
  assert.doesNotMatch(screen(), /this repository has no tracker/);
  assert.match(screen(), /↑↓ select +enter choose +r refresh\nq +close/);
});

test("choosing GitHub Issues with the keys saves it and shows its issues", async () => {
  const { calls, screen, pressAll } = await openSetup();
  await pressAll("down", "enter");
  assert.deepEqual(calls, [["save", "/web", "github", undefined]]);
  assert.match(screen(), /From \/web in github/);
});

test("clicking Beads saves it and shows its issues", async () => {
  const { calls, screen, clickOn } = await openSetup();
  await clickOn("Beads");
  assert.deepEqual(calls, [["save", "/web", "beads", undefined]]);
  assert.match(screen(), /From \/web in beads/);
});

test("choosing Linear lists its teams, and choosing a team saves it", async () => {
  const { calls, screen, pressAll } = await openSetup();
  await pressAll("enter");
  assert.match(screen(), /Design.*\n.*Engineering/);
  assert.match(screen(), /esc +back/);
  assert.deepEqual(calls, []);
  await pressAll("down", "enter");
  assert.deepEqual(calls, [["save", "/web", "linear", "ENG"]]);
  assert.match(screen(), /From \/web in linear/);
});

test("escape goes from the teams back to the trackers", async () => {
  const { calls, screen, pressAll } = await openSetup();
  await pressAll("enter", "escape");
  assert.match(screen(), /GitHub Issues/);
  assert.deepEqual(calls, []);
});

test("a failed check saves nothing, shows the whole fix and lets the person choose again", async () => {
  const checkTracker = async (_, kind) => {
    if (kind === "linear") throw failure("No Linear API key", { details: "Create a key.\nThen check again." });
  };
  const { calls, screen, pressAll } = await openSetup({ tracker: { checkTracker } });
  await pressAll("enter");
  assert.match(screen(), /No Linear API key/);
  assert.match(screen(), /Create a key\.\nThen check again\./);
  assert.deepEqual(calls, []);
  await pressAll("escape", "down", "enter");
  assert.deepEqual(calls, [["save", "/web", "github", undefined]]);
});

test("GitHub Issues isn't saved for a repository whose origin isn't on GitHub", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "issues-tui-"));
  t.after(() => rmSync(root, { recursive: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["remote", "add", "origin", "https://gitlab.com/owner/name.git"], { cwd: root });
  const checkTracker = (_, kind) => realTracker.checkTracker(root, kind);
  const { calls, screen, pressAll } = await openSetup({ tracker: { checkTracker } });
  await pressAll("down", "enter");
  assert.deepEqual(calls, []);
  assert.match(screen(), /origin isn't on GitHub/);
  assert.match(screen(), /Add the repository's GitHub copy/);
  await pressAll("escape");
  assert.match(screen(), /Linear *\n.*GitHub Issues *\n.*Beads/);
});

test("a missing Beads database is created only after y", async () => {
  const { calls, screen, pressAll } = await openSetup({ tracker: { checkTracker: missingDatabase } });
  await pressAll("down", "down", "enter");
  assert.match(screen(), /Create a Beads database/);
  assert.match(screen(), /y +create/);
  assert.deepEqual(calls, []);
  await pressAll("y");
  assert.deepEqual(calls, [
    ["create", "/web"],
    ["save", "/web", "beads", undefined],
  ]);
  assert.match(screen(), /From \/web in beads/);
});

test("any key but y creates no Beads database and saves nothing", async () => {
  const { calls, screen, pressAll } = await openSetup({ tracker: { checkTracker: missingDatabase } });
  await pressAll("down", "down", "enter", "enter");
  assert.deepEqual(calls, []);
  assert.match(screen(), /web has no issue tracker/);
});

test("a tracker set outside the panel ends the setup on the next refresh", async () => {
  const { panel, trackers, screen, pressAll, waitAMinute } = await openSetup();
  await pressAll("enter");
  trackers["/web"] = "github";
  waitAMinute();
  await panel.tick();
  assert.match(screen(), /From \/web in github/);
});

test("a choice still being checked when focus moves is saved for its own repository", async () => {
  let finishCheck;
  let finishFolder;
  const checkTracker = () => new Promise((resolve) => (finishCheck = resolve));
  const { panel, calls, screen, pressAll, focus } = await openSetup({
    trackers: { "/api": "github" },
    tracker: { checkTracker },
  });
  focus(new Promise((resolve) => (finishFolder = resolve)));
  const move = panel.tick();
  await settled();
  const choice = pressAll("down", "enter");
  finishFolder("/api");
  await move;
  finishCheck();
  await choice;
  assert.deepEqual(calls, [["save", "/web", "github", undefined]]);
  assert.match(screen(), /^api › GitHub Issues\n/);
  assert.match(screen(), /From \/api in github/);
  assert.doesNotMatch(screen(), /Tracker set|\/web/);
});

test("a check that fails after focus moved isn't shown over the new repository", async () => {
  let failCheck;
  let finishFolder;
  const checkTracker = () => new Promise((_, reject) => (failCheck = reject));
  const { panel, screen, pressAll, focus } = await openSetup({ tracker: { checkTracker } });
  focus(new Promise((resolve) => (finishFolder = resolve)));
  const move = panel.tick();
  await settled();
  const choice = pressAll("enter");
  finishFolder("/api");
  await move;
  failCheck(new Error("No Linear API key"));
  await choice;
  assert.match(screen(), /api has no issue tracker/);
  assert.doesNotMatch(screen(), /No Linear API key/);
});

test("a repository with a tracker whose issues fail to load shows the error", async () => {
  const listIssues = async () => {
    throw new Error("gh isn't logged in");
  };
  const { screen } = await openSetup({ trackers: { "/web": "github" }, tracker: { listIssues } });
  assert.match(screen(), /gh isn't logged in/);
  assert.doesNotMatch(screen(), /has no issue tracker/);
});
