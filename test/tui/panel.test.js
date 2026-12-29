import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import { createPanel } from "../../cli/tui/panel.js";
import { attachArgv, issueCommandArgv } from "../../cli/tui/tabs.js";
import { issue, plain } from "../support/tui.js";

async function openPanel(overrides = {}) {
  const calls = [];
  const published = [];
  let screen = "";
  const issues = [issue("#1"), issue("#2")];
  const { listIssues = async () => issues, prioritized = true, ...trackerOverrides } = overrides.tracker ?? {};
  const tracker = {
    repositoryAt: async (folder) => ({ root: folder, commonFolder: `${folder}/.git`, name: folder.slice(1) }),
    trackerKind: async () => "beads",
    listIssues: async (root) => ({ issues: await listIssues(root), prioritized }),
    showIssue: async (_, id) => issue(id, { body: `Body of ${id}` }),
    setStatus: async (...args) => calls.push(["status", ...args]),
    setPriority: async (...args) => calls.push(["priority", ...args]),
    setLabels: async (...args) => calls.push(["labels", ...args]),
    openWorktree: async (...args) => {
      calls.push(["worktree", ...args]);
      return { path: "/worktree" };
    },
    listLeftovers: async () => [],
    lastChange: async () => 0,
    publishOpenIssue: async (open) => published.push(open && { root: open.root, issueId: open.issue.id }),
    ...trackerOverrides,
  };
  const adapter = overrides.adapter !== null && {
    openTab: async ({ name, folder, command }) => calls.push(["tab", name, folder, command]),
    focusTab: async () => false,
    isShowing: async () => true,
    folderToFollow: async () => null,
    ...overrides.adapter,
  };
  const agents = { agentsByBranch: async () => new Map(), ...overrides.agents };
  const draw = (lines) => (screen = plain(lines));
  const panel = createPanel({
    tracker,
    adapter: adapter || null,
    agents,
    editor: overrides.editor,
    folder: "/web",
    command: "command" in overrides ? overrides.command : "agent",
    draw,
    quit: () => calls.push(["quit"]),
  });
  panel.resize({ columns: 40, rows: 30 });
  await panel.start();
  return { panel, calls, published, screen: () => screen };
}

test("starting an issue asks first, then opens its worktree in a tab", async () => {
  const { panel, calls, screen } = await openPanel();
  await panel.press("j");
  await panel.press("w");
  assert.match(screen(), /Start work on #2\?/);
  assert.deepEqual(calls, []);
  await panel.press("y");
  assert.deepEqual(calls, [
    ["worktree", "/web", "#2"],
    ["tab", "#2", "/worktree", issueCommandArgv("agent", "#2")],
  ]);
});

const branched = {
  listIssues: async () => [issue("#1", { branch: "1-search" })],
  showIssue: async () => issue("#1", { branch: "1-search" }),
};
const agentOn = (fields) =>
  new Map([["1-search", { activity: null, sessionId: "a1", worktree: "/work/1", ...fields }]]);

test("an issue's background agent opens without asking or changing the issue, from the list and an open issue", async () => {
  const { panel, calls, screen } = await openPanel({
    tracker: branched,
    agents: { agentsByBranch: async () => agentOn() },
  });
  assert.match(screen(), /w +open agent/);
  await panel.press("w");
  assert.equal(panel.state.confirm, null);
  await panel.press("enter");
  assert.match(screen(), /w +open agent/);
  await panel.press("w");
  const attach = ["tab", "#1", "/work/1", attachArgv("a1")];
  assert.deepEqual(calls, [attach, attach]);
});

test("an agent that began since the last check is opened instead of started twice", async () => {
  let found = new Map();
  const { panel, calls, screen } = await openPanel({
    tracker: branched,
    agents: { agentsByBranch: async () => found },
  });
  assert.match(screen(), /w +start/);
  await panel.press("w");
  assert.match(screen(), /Start work on #1\?/);
  found = agentOn();
  await panel.press("y");
  await panel.press("w");
  const attach = ["tab", "#1", "/work/1", attachArgv("a1")];
  assert.deepEqual(calls, [attach, attach]);
});

test("an interactive session's tab is focused, and nothing starts when it has none", async () => {
  const agents = { agentsByBranch: async () => agentOn({ sessionId: null }) };
  const openTabs = [{ name: "shell", folder: "/work/1" }];
  const focused = [];
  const focusTab = async ({ name, folder }) => {
    const tab = openTabs.find((each) => each.folder === folder && (name === null || each.name === name));
    if (tab) focused.push(tab);
    return Boolean(tab);
  };
  const { panel, calls } = await openPanel({ tracker: branched, agents, adapter: { focusTab } });
  await panel.press("w");
  openTabs.push({ name: "#1", folder: "/work/1" });
  await panel.press("w");
  assert.deepEqual(focused, openTabs);

  const elsewhere = await openPanel({ tracker: branched, agents });
  await elsewhere.panel.press("w");
  assert.match(elsewhere.screen(), /open in another\s+terminal/);
  assert.equal(elsewhere.panel.state.confirm, null);
  assert.deepEqual([...calls, ...elsewhere.calls], []);
});

test("nothing starts while agents can't be checked, and the reason shows until a check succeeds", async () => {
  let failing = true;
  const agentsByBranch = async () => {
    if (failing) throw new Error("claude took too long");
    return new Map();
  };
  const { panel, calls, screen } = await openPanel({ tracker: branched, agents: { agentsByBranch } });
  const reason = /Can't check for agents: claude took too\s+long/;
  assert.match(screen(), reason);
  await panel.press("w");
  assert.equal(panel.state.confirm, null);
  assert.match(screen(), reason);

  failing = false;
  await panel.tick();
  assert.doesNotMatch(screen(), reason);
  await panel.press("w");
  assert.match(screen(), /Start work on #1\?/);
  failing = true;
  await panel.press("y");
  assert.match(screen(), reason);
  assert.deepEqual(calls, []);
});

test("a failed check for agents doesn't replace the message of a running action", async () => {
  let finishStatus;
  let failing = false;
  const agentsByBranch = async () => {
    if (failing) throw new Error("claude took too long");
    return new Map();
  };
  const setStatus = () => new Promise((resolve) => (finishStatus = resolve));
  const { panel, screen } = await openPanel({ tracker: { setStatus }, agents: { agentsByBranch } });
  await panel.press("s");
  const action = panel.press("enter");
  failing = true;
  await panel.tick();
  assert.match(screen(), /Setting status of #1/);
  assert.doesNotMatch(screen(), /Can't check for agents/);
  finishStatus();
  await action;
  assert.match(screen(), /Can't check for agents/);
});

test("any key but y cancels a start", async () => {
  const { panel, calls } = await openPanel();
  await panel.press("w");
  await panel.press("enter");
  assert.deepEqual(calls, []);
  assert.equal(panel.state.confirm, null);
});

test("a refused start opens no tab and says why", async () => {
  const openWorktree = async () => {
    throw new Error("blocked by #9");
  };
  const { panel, calls, screen } = await openPanel({ tracker: { openWorktree } });
  await panel.press("w");
  await panel.press("y");
  assert.deepEqual(calls, []);
  assert.match(screen(), /blocked by #9/);
});

test("the status menu starts on the issue's status and sets the one chosen", async () => {
  const { panel, calls } = await openPanel();
  await panel.press("s");
  await panel.press("down");
  await panel.press("enter");
  assert.deepEqual(calls, [["status", "/web", "#1", "in-progress"]]);
});

const rowOf = (screen, text) => screen.split("\n").findIndex((row) => row.includes(text));

test("the priority menu starts on the issue's priority, saves the one chosen, None included, and shows it", async () => {
  let priority = 2;
  const found = () => issue("#1", { priority });
  const saved = [];
  const { panel, screen } = await openPanel({
    tracker: {
      listIssues: async () => [found()],
      showIssue: async () => found(),
      setPriority: async (root, id, chosen) => {
        saved.push([root, id, chosen]);
        priority = chosen;
      },
    },
  });
  await panel.press("p");
  assert.match(screen(), /None[^]*▂▄▆█ Urgent[^]*▂▄▆ +High[^]*▂▄ +Medium[^]*▂ +Low/);
  await panel.press("up");
  await panel.press("enter");
  assert.match(screen(), /#1 ▂▄▆█/);
  assert.match(screen(), /Priority of #1 set/);

  await panel.press("enter");
  await panel.press("p");
  await panel.click(rowOf(screen(), "None"));
  assert.doesNotMatch(screen(), /Urgent/);
  assert.deepEqual(saved, [
    ["/web", "#1", 1],
    ["/web", "#1", 0],
  ]);
});

test("escape leaves the priority as it was, and a failed save shows the reason", async () => {
  const setPriority = async () => {
    throw new Error("no connection");
  };
  const { panel, screen } = await openPanel({ tracker: { setPriority } });
  await panel.press("p");
  await panel.press("escape");
  assert.doesNotMatch(screen(), /no connection/);
  await panel.press("p");
  await panel.press("enter");
  assert.match(screen(), /no connection/);
  await panel.press("enter");
  assert.match(screen(), /Body of #1/);
});

test("priority isn't offered, and its key does nothing, when the tracker has none", async () => {
  const { panel, screen } = await openPanel({ tracker: { prioritized: false } });
  assert.doesNotMatch(screen(), /priority/);
  const before = screen();
  await panel.press("p");
  assert.equal(screen(), before);
});

const listLabels = async () => ({ issueLabels: ["bug"], names: ["ui", "bug", "docs"], groups: {} });

test("labels turned on and off are saved together, and only those the person changed", async () => {
  const { panel, calls, screen } = await openPanel({ tracker: { listLabels } });
  await panel.press("t");
  assert.match(screen(), /☑ bug[^]*☐ docs[^]*☐ ui/);
  await panel.press(" ");
  await panel.click(rowOf(screen(), "ui"));
  await panel.press("up");
  await panel.press(" ");
  await panel.press(" ");
  assert.deepEqual(calls, []);
  await panel.press("enter");
  assert.deepEqual(calls, [
    ["labels", "/web", "#1", { addLabels: ["ui"], removeLabels: ["bug"], createLabels: false }],
  ]);
  assert.match(screen(), /Labels of #1 set/);
});

test("escape, and saving without a change, leave the labels alone", async () => {
  const { panel, calls, screen } = await openPanel({ tracker: { listLabels } });
  await panel.press("t");
  await panel.press(" ");
  await panel.press("escape");
  await panel.press("t");
  await panel.press(" ");
  await panel.press(" ");
  await panel.press("enter");
  assert.deepEqual(calls, []);
  assert.match(screen(), /Title of #1/);
});

test("the label menu can be closed while its labels load, and stays closed", async () => {
  const loading = Promise.withResolvers();
  const { panel, screen } = await openPanel({ tracker: { listLabels: () => loading.promise } });
  const opened = panel.press("t");
  assert.match(screen(), /Loading labels/);
  for (const key of [" ", "n", "down", "enter"]) await panel.press(key);
  await panel.press("escape");
  loading.resolve(await listLabels());
  await opened;
  assert.match(screen(), /Title of #1/);
});

test("labels that can't be loaded or saved show the reason, and the panel still takes keys", async () => {
  const fail = async () => {
    throw new Error("no connection");
  };
  for (const tracker of [{ listLabels: fail }, { listLabels, setLabels: fail }]) {
    const { panel, screen } = await openPanel({ tracker });
    await panel.press("t");
    if (tracker.setLabels) {
      await panel.press(" ");
      await panel.press("enter");
    }
    assert.match(screen(), /no connection/);
    await panel.press("enter");
    assert.match(screen(), /Body of #1/);
  }
});

test("turning on a label turns off the other from its group", async () => {
  const names = ["bug", "size > large", "size > small"];
  const groups = { "size > large": "size", "size > small": "size" };
  const { panel, calls } = await openPanel({
    tracker: { listLabels: async () => ({ issueLabels: ["bug", "size > large"], names, groups }) },
  });
  await panel.press("t");
  await panel.press("pagedown");
  await panel.press(" ");
  await panel.press("enter");
  assert.deepEqual(calls, [
    ["labels", "/web", "#1", { addLabels: ["size > small"], removeLabels: ["size > large"], createLabels: false }],
  ]);
});

test("without a list of labels, the listed issues' are offered and a new one can be typed", async () => {
  const { panel, calls, screen } = await openPanel({
    tracker: {
      listIssues: async () => [issue("#1"), issue("#2", { labels: ["ui"] })],
      listLabels: async () => ({ issueLabels: [], names: null, groups: {} }),
    },
  });
  await panel.press("t");
  assert.match(screen(), /#1 has no labels[^]*☐ ui/);
  await panel.press("n");
  for (const key of ["q", "x", "backspace", " ", "n", "up", "\x1b[H", "j"]) await panel.press(key);
  assert.match(screen(), /New label: q nj/);
  await panel.press("enter");
  assert.match(screen(), /☑ q nj[^]*☐ ui/);
  await panel.press("n");
  await panel.press("z");
  await panel.press("escape");
  await panel.press("enter");
  assert.deepEqual(calls, [["labels", "/web", "#1", { addLabels: ["q nj"], removeLabels: [], createLabels: true }]]);
});

test("a repository without labels says so, and a long list scrolls with the selection", async () => {
  const labelsNamed = (names) => ({ listLabels: async () => ({ issueLabels: [], names, groups: {} }) });
  const empty = await openPanel({ tracker: labelsNamed([]) });
  await empty.panel.press("t");
  assert.match(empty.screen(), /web has no labels/);

  const names = Array.from({ length: 60 }, (_, index) => `label-${index + 10}`);
  const { panel, screen } = await openPanel({ tracker: labelsNamed(names) });
  await panel.press("t");
  assert.doesNotMatch(screen(), /label-69/);
  for (let index = 0; index < 59; index += 1) await panel.press("down");
  assert.match(screen(), /label-69/);
});

test("clicking an issue opens it, and escape returns to the list", async () => {
  const { panel, screen } = await openPanel();
  const row = screen()
    .split("\n")
    .findIndex((line) => line.includes("Title of #2"));
  await panel.click(row);
  assert.match(screen(), /Body of #2/);
  await panel.press("escape");
  assert.match(screen(), /○ Todo {2}2/);
});

test("the panel follows the focused terminal to another repository", async () => {
  const adapter = { folderToFollow: async () => "/api" };
  const { panel } = await openPanel({ adapter });
  await panel.tick();
  assert.equal(panel.state.repository.name, "api");
});

test("outside a repository, the panel names the focused terminal's folder", async () => {
  const folders = [`${homedir()}/Code`, "/srv/files"];
  const adapter = { folderToFollow: async () => folders.shift() };
  const { panel, screen } = await openPanel({ tracker: { repositoryAt: async () => null }, adapter });
  assert.match(screen(), /^\/web isn't in a git repository/m);
  await panel.tick();
  assert.match(screen(), /^~\/Code isn't in a git repository/m);
  await panel.tick();
  assert.match(screen(), /^\/srv\/files isn't in a git repository/m);
});

test("no folder is said to lack a repository before it has been checked", async () => {
  let finishCheck;
  const repositoryAt = (folder) =>
    folder === "/web" ? Promise.resolve(null) : new Promise((resolve) => (finishCheck = resolve));
  const adapter = { folderToFollow: async () => "/api" };
  const { panel, screen } = await openPanel({ tracker: { repositoryAt }, adapter });
  const tick = panel.tick();
  await new Promise(setImmediate);
  panel.resize({ columns: 50, rows: 30 });
  assert.doesNotMatch(screen(), /\/api/);
  finishCheck(null);
  await tick;
  assert.match(screen(), /^\/api isn't in a git repository/m);
});

test("a list that arrives after moving to another repository is dropped", async () => {
  let finishSlowList;
  const listIssues = (root) =>
    root === "/slow" ? new Promise((resolve) => (finishSlowList = resolve)) : Promise.resolve([issue("#1")]);
  const folders = ["/slow", "/web"];
  const adapter = { folderToFollow: async () => folders.shift() };
  const { panel } = await openPanel({ tracker: { listIssues }, adapter });
  const slowTick = panel.tick();
  await new Promise(setImmediate);
  await panel.tick();
  finishSlowList([issue("#99")]);
  await slowTick;
  assert.deepEqual(
    panel.state.issues.map(({ id }) => id),
    ["#1"],
  );
});

test("a change announced by the issues CLI refreshes the list", async () => {
  let change = 0;
  let lists = 0;
  const tracker = { lastChange: async () => change, listIssues: async () => (lists++, []) };
  const { panel } = await openPanel({ tracker });
  await panel.tick();
  assert.equal(lists, 1);
  change = 1;
  await panel.tick();
  assert.equal(lists, 2);
});

test("an open issue is published with its checkout, and cleared on going back to the list", async () => {
  const { panel, published } = await openPanel();
  await panel.press("enter");
  await panel.published();
  assert.deepEqual(published.at(-1), { root: "/web", issueId: "#1" });
  await panel.press("escape");
  await panel.published();
  assert.equal(published.at(-1), null);
});

test("selecting an issue without opening it publishes nothing", async () => {
  const { panel, published } = await openPanel();
  await panel.press("j");
  await panel.published();
  assert.deepEqual(published, [null]);
});

test("moving to another worktree of the repository publishes the issue for that checkout", async () => {
  const repositoryAt = async (root) => ({ root, commonFolder: "/web/.git", name: "web" });
  const adapter = { folderToFollow: async () => "/worktree" };
  const { panel, published } = await openPanel({ tracker: { repositoryAt }, adapter });
  await panel.press("enter");
  await panel.tick();
  await panel.published();
  assert.deepEqual(published.at(-1), { root: "/worktree", issueId: "#1" });
});

test("a panel publishes its issue again when its tab comes back into view, and nothing while hidden", async () => {
  let visible = true;
  const adapter = { isShowing: async () => visible };
  const { panel, published } = await openPanel({ adapter });
  await panel.press("enter");
  await panel.published();
  const before = published.length;
  visible = false;
  await panel.tick();
  assert.equal(published.length, before);
  visible = true;
  await panel.tick();
  await panel.published();
  assert.deepEqual(published.slice(before), [{ root: "/web", issueId: "#1" }]);
});

test("a failed publish is shown without retrying forever", async () => {
  let attempts = 0;
  const publishOpenIssue = async () => {
    attempts++;
    throw new Error("unknown command");
  };
  const { panel, screen } = await openPanel({ tracker: { publishOpenIssue } });
  await panel.published();
  attempts = 0;
  await panel.press("enter");
  await panel.published();
  assert.equal(attempts, 1);
  assert.match(screen(), /Can't tell Claude which issue is open/);
});

test("an agent's activity follows its session without reloading the issues", async () => {
  let lists = 0;
  let agents = agentOn({ activity: "working" });
  const withBranch = issue("#1", { branch: "1-search" });
  const tracker = { listIssues: async () => (lists++, [withBranch]), showIssue: async () => withBranch };
  const { panel, screen } = await openPanel({ tracker, agents: { agentsByBranch: async () => agents } });
  assert.match(screen(), /#1 +● working$/m);
  agents = agentOn({ activity: "waiting" });
  await panel.tick();
  assert.match(screen(), /#1 +● waiting$/m);
  assert.equal(lists, 1);
  await panel.press("enter");
  assert.match(screen(), /^Agent +● waiting$/m);
  agents = new Map();
  await panel.tick();
  assert.doesNotMatch(screen(), /●/);
});

test("activity that arrives after moving to another repository is dropped", async () => {
  let finishSlowCheck;
  const agentsByBranch = (root) =>
    root === "/slow" ? new Promise((resolve) => (finishSlowCheck = resolve)) : Promise.resolve(new Map());
  const folders = ["/slow", "/web"];
  const adapter = { folderToFollow: async () => folders.shift() };
  const tracker = { listIssues: async () => [issue("#1", { branch: "1-search" })] };
  const { panel, screen } = await openPanel({ tracker, adapter, agents: { agentsByBranch } });
  const slowTick = panel.tick();
  await new Promise(setImmediate);
  await panel.tick();
  finishSlowCheck(agentOn({ activity: "working" }));
  await slowTick;
  assert.doesNotMatch(screen(), /●/);
});

test("an issue whose tab is already open is focused rather than started or attached to again", async () => {
  const focusTab = async ({ name }) => name === "#1";
  const started = await openPanel({ adapter: { focusTab } });
  await started.panel.press("w");
  await started.panel.press("y");
  assert.deepEqual(started.calls, [["worktree", "/web", "#1"]]);
  assert.match(started.screen(), /#1 is already open in its tab/);

  const agents = { agentsByBranch: async () => agentOn() };
  const attached = await openPanel({ tracker: branched, agents, adapter: { focusTab } });
  await attached.panel.press("w");
  assert.deepEqual(attached.calls, []);
});

test("without a command of the wrapper's, a started issue's tab runs the repository's setting", async () => {
  const tracker = { startCommand: async (root) => `agent in ${root}` };
  const { panel, calls } = await openPanel({ tracker, command: null });
  await panel.press("w");
  await panel.press("y");
  assert.deepEqual(calls.at(-1), ["tab", "#1", "/worktree", issueCommandArgv("agent in /web", "#1")]);
});

test("without an adapter, the panel stays on its repository, and w isn't offered and does nothing", async () => {
  const { panel, calls, screen } = await openPanel({
    tracker: branched,
    agents: { agentsByBranch: async () => agentOn({ activity: "working" }) },
    adapter: null,
  });
  await panel.tick();
  assert.equal(panel.state.repository.name, "web");
  assert.match(screen(), /● working/);
  assert.match(screen(), /s +status/);
  assert.doesNotMatch(screen(), /open agent|start/);
  const before = screen();
  await panel.press("w");
  await panel.press("y");
  assert.equal(screen(), before);
  await panel.press("enter");
  assert.doesNotMatch(screen(), /open agent|start/);
  assert.deepEqual(calls, []);
});

for (const action of ["isShowing", "folderToFollow"]) {
  test(`a failed ${action} shows the reason, and the panel keeps refreshing until it succeeds`, async () => {
    let failing = true;
    let change = 0;
    const issues = [issue("#1")];
    const adapter = {
      [action]: () => {
        if (failing) throw new Error("no such session");
        return action === "isShowing" ? true : null;
      },
    };
    const tracker = { lastChange: async () => change, listIssues: async () => [...issues] };
    const { panel, screen } = await openPanel({ adapter, tracker });
    issues.push(issue("#2"));
    change = 1;
    await panel.tick();
    assert.match(screen(), /Can't reach the terminal app: no such\s+session/);
    assert.match(screen(), /Title of #2/);
    failing = false;
    await panel.tick();
    assert.doesNotMatch(screen(), /Can't reach the terminal app/);
  });
}

for (const action of ["focusTab", "openTab"]) {
  test(`a failed ${action} shows the reason, and the panel still takes keys`, async () => {
    const fail = async () => {
      throw new Error("no such session");
    };
    const { panel, screen } = await openPanel({ adapter: { [action]: fail } });
    await panel.press("w");
    await panel.press("y");
    assert.match(screen(), /no such session/);
    await panel.press("enter");
    assert.match(screen(), /Body of #1/);
  });
}

test("closing publishes that no issue is open and draws nothing more", async () => {
  const { panel, published, screen } = await openPanel();
  await panel.press("enter");
  const before = screen();
  await panel.close();
  assert.equal(published.at(-1), null);
  await panel.press("escape");
  assert.equal(screen(), before);
});

test("closing a panel in a hidden tab leaves what another panel published", async () => {
  let showing = true;
  const { panel, published } = await openPanel({ adapter: { isShowing: async () => showing } });
  await panel.press("enter");
  showing = false;
  await panel.tick();
  await panel.close();
  assert.deepEqual(published.at(-1), { root: "/web", issueId: "#1" });
});

const settle = () => new Promise(setImmediate);
const LONG_PATH = "/home/sam/.local/share/issues/worktrees/a-long-repository-name/9-a-branch-with-a-very-long-name/end";
const leftover = (fields) => ({
  issue: issue("#9", { status: "done", branch: "9-old" }),
  path: LONG_PATH,
  main: "/web",
  problems: [],
  removals: [`worktree ${LONG_PATH}`, "branch 9-old", "Claude session a1 (old work)"],
  ...fields,
});

// A panel with a finished issue #9 whose worktree a fake cleanup removes.
async function openPanelWithLeftover({ found = leftover(), result, tracker, ...overrides } = {}) {
  const cleanups = [];
  let leftovers = [found];
  const opened = await openPanel({
    ...overrides,
    tracker: {
      listLeftovers: async () => leftovers,
      inspectLeftover: async () => found,
      cleanUpLeftover: async (...args) => {
        cleanups.push(args);
        const outcome = result ?? { removed: found.removals, problems: [] };
        if (outcome.removed.length) leftovers = [];
        return outcome;
      },
      ...tracker,
    },
  });
  await settle();
  return { ...opened, cleanups };
}

test("cleaning up a finished issue names everything it removes, asks first, and drops the issue", async () => {
  const { panel, cleanups, screen } = await openPanelWithLeftover();
  assert.match(screen(), /Todo {2}2[^]*Finished, with a worktree {2}1 *\n {2}✓ #9/);
  assert.doesNotMatch(screen(), /clean up/);
  await panel.press("c");
  assert.equal(panel.state.confirm, null);
  await panel.press("pagedown");
  assert.match(screen(), /c +clean up/);
  assert.doesNotMatch(screen(), /w +start/);
  await panel.press("c");
  assert.match(screen(), /Clean up #9\? This removes:/);
  const unwrapped = screen().replace(/\n +/g, "").replace(/\s/g, "");
  for (const removal of leftover().removals) assert.ok(unwrapped.includes(removal.replace(/\s/g, "")), removal);
  assert.deepEqual(cleanups, []);
  await panel.press("y");
  assert.deepEqual(cleanups, [["/web", "#9", leftover().removals]]);
  assert.match(screen(), /Cleaned up #9/);
  assert.doesNotMatch(screen(), /Finished, with a worktree/);
});

test("any key but y cancels a cleanup", async () => {
  const { panel, cleanups, screen } = await openPanelWithLeftover();
  await panel.press("pagedown");
  await panel.press("c");
  await panel.press("enter");
  assert.equal(panel.state.confirm, null);
  assert.deepEqual(cleanups, []);
  assert.match(screen(), /#9/);
});

test("an issue that can't be cleaned up shows every reason and is never asked about", async () => {
  const problems = ["The worktree is locked.", "9-old isn't merged into main."];
  const { panel, cleanups, screen } = await openPanelWithLeftover({ found: leftover({ problems }) });
  assert.match(screen(), /The worktree is locked/);
  await panel.press("pagedown");
  await panel.press("c");
  assert.match(screen(), /#9 can't be cleaned up[^]*• The worktree is locked\.\n• 9-old isn't merged into main\./);
  await panel.press("y");
  assert.deepEqual(cleanups, []);
});

test("a cleanup refused after the answer keeps the issue, and one that leaves something says what", async () => {
  const refused = await openPanelWithLeftover({ result: { removed: [], problems: ["A session is working."] } });
  await refused.panel.press("pagedown");
  await refused.panel.press("c");
  await refused.panel.press("y");
  assert.match(refused.screen(), /#9 wasn't cleaned up:\n• A session is working/);
  assert.match(refused.screen(), /Finished, with a worktree/);

  const partial = await openPanelWithLeftover({ result: { removed: ["worktree"], problems: ["Kept the branch."] } });
  await partial.panel.press("pagedown");
  await partial.panel.press("c");
  await partial.panel.press("y");
  assert.match(partial.screen(), /not\s+everything:\n• Kept the branch/);
  assert.doesNotMatch(partial.screen(), /Finished, with a worktree/);
});

test("the list and the keys work while leftovers are checked, and a failed check keeps the open issues", async () => {
  let failCheck;
  const listLeftovers = () => new Promise((_, reject) => (failCheck = reject));
  const { panel, screen } = await openPanel({ tracker: { listLeftovers } });
  await panel.press("j");
  assert.equal(panel.state.selectedId, "#2");
  failCheck(new Error("gh took too long"));
  await settle();
  assert.match(screen(), /Title of #2/);
  assert.match(screen(), /Can't check for finished issues'\s+worktrees: gh took too long/);
});

test("an issue that's open again isn't offered a cleanup", async () => {
  const listIssues = async () => [issue("#9")];
  const { panel, screen } = await openPanelWithLeftover({ tracker: { listIssues } });
  assert.doesNotMatch(screen(), /Finished|clean up/);
  await panel.press("c");
  assert.equal(panel.state.confirm, null);
});

test("a check that began before a cleanup doesn't bring the issue back", async () => {
  let change = 0;
  let checks = 0;
  let finishSlowCheck;
  const listLeftovers = async () => {
    checks++;
    if (checks === 2) return new Promise((resolve) => (finishSlowCheck = resolve));
    return checks === 1 ? [leftover()] : [];
  };
  const tracker = { listLeftovers, lastChange: async () => change };
  const { panel, screen } = await openPanelWithLeftover({ tracker });
  await panel.press("pagedown");
  change = 1;
  await panel.tick();
  await panel.press("c");
  await panel.press("y");
  finishSlowCheck([leftover()]);
  await settle();
  assert.doesNotMatch(screen(), /Finished, with a worktree/);
});

test("cleaning up the worktree the panel is in moves it to the main checkout, where it stays", async () => {
  let isRemoved = false;
  const repositoryAt = async (root) =>
    root === LONG_PATH && isRemoved ? null : { root, commonFolder: "/web/.git", name: "web" };
  const cleanUpLeftover = async () => {
    isRemoved = true;
    return { removed: ["worktree"], problems: [] };
  };
  const adapter = { folderToFollow: async () => LONG_PATH };
  const { panel, screen } = await openPanelWithLeftover({ tracker: { repositoryAt, cleanUpLeftover }, adapter });
  await panel.tick();
  assert.equal(panel.state.repository.root, LONG_PATH);
  await panel.press("pagedown");
  await panel.press("c");
  await panel.press("y");
  await panel.tick();
  assert.equal(panel.state.repository.root, "/web");
  assert.match(screen(), /Cleaned up #9/);
});

for (const [place, keys] of [
  ["the selected issue", []],
  ["an open issue", ["enter"]],
]) {
  test(`editing ${place} saves over the issue as it was read, then shows what was saved`, async () => {
    let stored = issue("#1", { title: "Old title", body: "Old body" });
    const saves = [];
    const { panel, screen } = await openPanel({
      tracker: {
        listIssues: async () => [stored],
        showIssue: async () => stored,
        saveText: async (root, read, edits) => {
          saves.push([root, read, edits]);
          stored = { ...stored, ...edits };
        },
      },
      editor: {
        edit: async (_, save) => {
          await save({ title: "New title" });
          return true;
        },
      },
    });
    const read = stored;
    for (const key of keys) await panel.press(key);
    assert.match(screen(), /e +edit/);
    await panel.press("e");
    assert.deepEqual(saves, [["/web", read, { title: "New title" }]]);
    assert.match(screen(), /New title/);
    assert.match(screen(), /Saved #1/);
  });
}

test("an edit without changes says so", async () => {
  const { panel, screen } = await openPanel({ editor: { edit: async () => false } });
  await panel.press("e");
  assert.match(screen(), /#1 wasn't changed, so nothing was\s+saved/);
});

test("where unsaved text is kept stays on screen when the refresh after it fails too", async () => {
  let offline = false;
  const { panel, screen } = await openPanel({
    tracker: {
      hasTracker: async () => true,
      listIssues: async () => {
        if (offline) throw new Error("no network");
        return [issue("#1")];
      },
    },
    editor: {
      edit: async () => {
        offline = true;
        throw Object.assign(new Error("Not saved: no network."), { items: ["/kept/1.md"], keepsText: true });
      },
    },
  });
  await panel.press("e");
  assert.match(screen(), /Not saved: no network\./);
  assert.match(screen(), /\/kept\/1\.md/);
});

const grouped = [
  issue("#1", { status: "in-progress" }),
  issue("#2", { status: "in-progress" }),
  issue("#3"),
  issue("#4", { status: "backlog" }),
];
const openGroupedPanel = (listIssues = async () => grouped) => openPanel({ tracker: { listIssues } });
const selectedRow = (panel) => panel.state.selectedId ?? panel.state.selectedGroupId;

test("space folds the selected issue's group into its heading, and space or enter there unfolds it", async () => {
  const { panel, screen } = await openGroupedPanel();
  assert.match(screen(), /▾ ◐ In progress {2}2/);
  for (const expand of [" ", "enter"]) {
    await panel.press("j");
    await panel.press(" ");
    assert.match(screen(), /▸ ◐ In progress {2}2 *\n\n▾ ○ Todo {2}1/);
    assert.equal(selectedRow(panel), "in-progress");
    await panel.press(expand);
    assert.match(screen(), /▾ ◐ In progress {2}2[^]*#1[^]*#2/);
    assert.equal(selectedRow(panel), "#1");
  }
});

test("moving through the list stops at collapsed headings only", async () => {
  const { panel } = await openGroupedPanel();
  await panel.press("j");
  await panel.press("j");
  await panel.press(" ");
  const visited = [];
  for (const key of ["j", "k", "k", "k"]) {
    await panel.press(key);
    visited.push(selectedRow(panel));
  }
  assert.deepEqual(visited, ["#4", "todo", "#2", "#1"]);
});

test("clicking a heading folds or unfolds its group", async () => {
  const { panel, screen } = await openGroupedPanel();
  await panel.click(rowOf(screen(), "Todo"));
  assert.doesNotMatch(screen(), /#3/);
  assert.equal(selectedRow(panel), "todo");
  await panel.click(rowOf(screen(), "Title of #1"));
  assert.match(screen(), /Body of #1/);
  await panel.press("escape");
  assert.equal(selectedRow(panel), "#1");
  assert.match(screen(), /▸ ○ Todo {2}1/);
  await panel.click(rowOf(screen(), "Todo"));
  assert.match(screen(), /#3/);
});

test("with a heading selected, the keys that act on an issue do nothing and aren't offered", async () => {
  const { panel, calls, screen } = await openGroupedPanel();
  assert.match(screen(), /space collapse/);
  await panel.press(" ");
  assert.match(screen(), /space expand/);
  assert.doesNotMatch(screen(), /status|priority|edit|start|open/);
  const before = screen();
  for (const key of ["s", "p", "e", "w", "c"]) await panel.press(key);
  assert.equal(screen(), before);
  assert.deepEqual(calls, []);
});

test("groups stay collapsed across refreshes, and another repository starts with them expanded", async () => {
  const { panel, screen } = await openPanel({
    tracker: { listIssues: async () => grouped },
    adapter: { folderToFollow: async () => "/api" },
  });
  await panel.press(" ");
  await panel.press("r");
  assert.match(screen(), /▸ ◐ In progress/);
  assert.equal(selectedRow(panel), "in-progress");
  await panel.tick();
  assert.match(screen(), /^api/);
  assert.doesNotMatch(screen(), /▸/);
  assert.equal(selectedRow(panel), "#1");
});

test("a refresh that hides what was selected selects something visible", async () => {
  let issues = grouped;
  const { panel, screen } = await openGroupedPanel(async () => issues);
  await panel.click(rowOf(screen(), "Todo"));
  await panel.press("k");
  assert.equal(selectedRow(panel), "#2");
  issues = [issue("#1", { status: "in-progress" }), issue("#2"), issue("#3")];
  await panel.press("r");
  assert.equal(selectedRow(panel), "todo");
  issues = [issue("#1", { status: "in-progress" })];
  await panel.press("r");
  assert.equal(selectedRow(panel), "#1");
});
