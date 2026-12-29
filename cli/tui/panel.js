// The panel's state, and what keys, clicks and the passing of time do to it.
import { isDeepStrictEqual } from "node:util";
import { PRIORITIES, STATUSES } from "../../core/issue.js";
import { isInside } from "../claude-sessions.js";
import { listedGroups, selectableRows } from "./groups.js";
import { createLabelMenu } from "./label-menu.js";
import { createPublisher } from "./publisher.js";
import { createSetup } from "./setup.js";
import { issueTabs } from "./tabs.js";
import { tintsFor } from "./tints.js";
import { activeIssue, activeLeftover, modeOf, render } from "./view.js";

const REFRESH_INTERVAL = 60_000;
const PRIORITY_VALUES = [...PRIORITIES.keys()];

// An error whose message is followed by a list, such as every reason a cleanup was refused.
const errorListing = (message, items) => Object.assign(new Error(message), { items });

export function createPanel({
  tracker,
  adapter,
  agents,
  editor,
  folder,
  command,
  noColor = false,
  draw,
  quit,
  now = Date.now,
}) {
  const state = {
    folder: null,
    repository: null,
    trackerKind: null,
    prioritized: false,
    issues: null,
    leftovers: [],
    leftoversProblem: null,
    agents: new Map(),
    agentsProblem: null,
    hasAdapter: Boolean(adapter),
    adapterProblem: null,
    collapsedGroups: new Set(),
    selectedId: null,
    selectedGroupId: null,
    detail: null,
    menu: null,
    confirm: null,
    setup: null,
    notice: null,
    working: false,
    scroll: 0,
    noColor,
    tints: null,
  };
  let currentFolder = folder;
  let size = { columns: 36, rows: 24 };
  let frame = { lines: [], scroll: 0, room: 0 };
  let refreshedAt = 0;
  let latestRefresh = 0;
  let seenChange = 0;
  let listScroll = 0;
  let scrollBehindMenu = 0;
  let visible = true;
  let closed = false;
  let latestAction = Promise.resolve();
  let leftoversCheck = null;
  let removedWorktree = null;
  const tabs = adapter && issueTabs(adapter);
  const publisher = createPublisher({
    publish: tracker.publishOpenIssue,
    onError: (error) => notifyInBackground({ text: `Can't tell Claude which issue is open: ${error.message}` }),
  });

  function shownIssue() {
    if (!state.repository || !state.detail?.issue) return null;
    const { id, title, url } = state.detail.issue;
    return { root: state.repository.root, issue: { id, title, url } };
  }

  function paint() {
    if (closed) return;
    frame = render(state, size);
    state.scroll = frame.scroll;
    draw(frame.lines.map(({ text }) => text));
    if (visible) publisher.show(shownIssue());
  }

  const isCurrent = (repository) => state.repository?.commonFolder === repository.commonFolder;

  function notify(tone, text) {
    state.notice = { tone, text };
    paint();
  }

  // An error from work the person didn't ask for never replaces a notice that says where their text is kept.
  function notifyInBackground(notice) {
    if (state.notice?.keepsText) return;
    state.notice = { tone: "error", ...notice };
    paint();
  }

  // Selects an issue, a collapsed group's heading, or nothing.
  const select = ({ issueId = null, groupId = null } = {}) =>
    Object.assign(state, { selectedId: issueId, selectedGroupId: groupId });

  const isSelected = ({ issueId = null, groupId = null }) =>
    issueId === state.selectedId && groupId === state.selectedGroupId;

  const holdsSelectedIssue = ({ issues }) => issues.some(({ id }) => id === state.selectedId);

  // An issue that moved into a collapsed group gives the selection to that group's heading.
  function keepSelectionListed() {
    const groups = listedGroups(state);
    const rows = selectableRows(groups);
    if (rows.some(isSelected)) return;
    const hidingGroup = groups.find(holdsSelectedIssue);
    select(hidingGroup ? { groupId: hidingGroup.id } : rows[0]);
  }

  async function refreshTrackerKind(repository) {
    const trackerKind = await tracker.trackerKind(repository.root).catch(() => null);
    if (!isCurrent(repository) || trackerKind === state.trackerKind) return;
    state.trackerKind = trackerKind;
    paint();
  }

  async function refresh() {
    const { repository, detail } = state;
    if (!repository) return;
    refreshTrackerKind(repository);
    refreshedAt = now();
    const refreshNumber = ++latestRefresh;
    const isStale = () => refreshNumber !== latestRefresh || !isCurrent(repository);
    try {
      const [{ issues, prioritized }, issue] = await Promise.all([
        tracker.listIssues(repository.root),
        detail ? tracker.showIssue(repository.root, detail.issueId) : null,
      ]);
      if (isStale()) return;
      setup.leave();
      Object.assign(state, { issues, prioritized });
      if (detail && state.detail === detail) detail.issue = issue;
      if (state.notice?.fromRefresh) state.notice = null;
      keepSelectionListed();
      refreshLeftovers();
    } catch (error) {
      const hasTracker = isStale() || (await tracker.hasTracker(repository.root).catch(() => true));
      if (isStale()) return;
      if (hasTracker) {
        setup.leave();
        notifyInBackground({ text: error.message, fromRefresh: true });
      } else {
        setup.enter();
        if (state.notice?.fromRefresh) state.notice = null;
      }
    }
    paint();
  }

  // Runs beside the list and the keys, since it asks git and the tracker about every worktree. One check runs at a
  // time, and another follows it when the list was refreshed meanwhile.
  async function refreshLeftovers() {
    if (leftoversCheck) {
      leftoversCheck.again = true;
      return;
    }
    const check = { again: false };
    leftoversCheck = check;
    const checked = await tracker.listLeftovers(state.repository.root).then(
      (leftovers) => ({ leftovers, leftoversProblem: null }),
      (error) => ({ leftoversProblem: `Can't check for finished issues' worktrees: ${error.message}` }),
    );
    if (leftoversCheck !== check) return;
    leftoversCheck = null;
    Object.assign(state, checked);
    if (state.issues) keepSelectionListed();
    paint();
    if (check.again) await refreshLeftovers();
  }

  // Resolves to whether the agents could be checked.
  async function refreshAgents() {
    const { repository } = state;
    if (!repository) return false;
    const checked = await agents.agentsByBranch(repository.root).then(
      (found) => ({ agents: found, agentsProblem: null }),
      (error) => ({ agents: new Map(), agentsProblem: `Can't check for agents: ${error.message}` }),
    );
    if (!isCurrent(repository)) return false;
    if (!isDeepStrictEqual(checked, { agents: state.agents, agentsProblem: state.agentsProblem })) {
      Object.assign(state, checked);
      paint();
    }
    return checked.agentsProblem === null;
  }

  async function refreshIssuesWhenDue() {
    const change = await tracker.lastChange();
    if (change !== seenChange || now() - refreshedAt >= REFRESH_INTERVAL) {
      seenChange = change;
      await refresh();
    }
  }

  async function followFolder(nextFolder) {
    currentFolder = nextFolder;
    const repository = await tracker.repositoryAt(nextFolder);
    if (currentFolder !== nextFolder) return;
    if (repository && isCurrent(repository)) {
      Object.assign(state, { folder: nextFolder, repository });
      paint();
      return;
    }
    leftoversCheck = null;
    const nothing = {
      trackerKind: null,
      prioritized: false,
      issues: null,
      leftovers: [],
      leftoversProblem: null,
      agents: new Map(),
      agentsProblem: null,
      collapsedGroups: new Set(),
      selectedId: null,
      selectedGroupId: null,
      detail: null,
      menu: null,
      confirm: null,
      setup: null,
    };
    Object.assign(state, nothing, { scroll: 0, folder: nextFolder, repository });
    if (!state.working && !state.notice?.keepsText) state.notice = null;
    paint();
    await refresh();
  }

  function showAdapterProblem(error) {
    const problem = error && `Can't reach the terminal app: ${error.message}`;
    if (problem === state.adapterProblem) return;
    state.adapterProblem = problem;
    paint();
  }

  // A terminal left in a worktree that was cleaned up has no repository to follow it to.
  const isRemoved = async (folder) =>
    removedWorktree !== null && isInside(folder, removedWorktree) && !(await tracker.repositoryAt(folder));

  async function followTerminal() {
    let folderToFollow = null;
    try {
      const wasVisible = visible;
      visible = await adapter.isShowing();
      if (visible && !wasVisible) publisher.republish(shownIssue());
      if (visible && !state.working) folderToFollow = await adapter.folderToFollow();
      showAdapterProblem(null);
    } catch (error) {
      showAdapterProblem(error);
    }
    if (!folderToFollow || folderToFollow === currentFolder || (await isRemoved(folderToFollow))) return;
    await followFolder(folderToFollow);
  }

  async function tick() {
    if (adapter) await followTerminal();
    if (!visible) return;
    await Promise.all([refreshIssuesWhenDue(), refreshAgents()]);
  }

  function showProgress(message, task) {
    latestAction = runAction(message, task);
    return latestAction;
  }

  async function runAction(message, task) {
    state.working = true;
    notify("busy", message);
    try {
      const text = await task();
      state.notice = text ? { tone: "done", text } : null;
    } catch (error) {
      state.notice = { tone: "error", text: error.message, items: error.items, keepsText: error.keepsText };
    } finally {
      state.working = false;
    }
    paint();
  }

  async function work(message, task) {
    if (state.working) return;
    await showProgress(message, task);
    await refresh();
  }

  const setup = createSetup({ state, tracker, work, paint });

  const PROPERTY_SETTERS = { status: tracker.setStatus, priority: tracker.setPriority };
  const capitalized = (word) => word[0].toUpperCase() + word.slice(1);

  const setProperty = ({ issueId, property }, value) => {
    const { root } = state.repository;
    closeMenu();
    return work(`Setting ${property} of ${issueId}…`, async () => {
      await PROPERTY_SETTERS[property](root, issueId, value);
      return `${capitalized(property)} of ${issueId} set`;
    });
  };

  function editText() {
    const issueId = activeIssue(state)?.id;
    if (!issueId || state.working) return;
    const { root } = state.repository;
    return work(`Editing ${issueId}…`, async () => {
      const issue = await tracker.showIssue(root, issueId);
      const saved = await editor.edit(issue, (edits) => tracker.saveText(root, issue, edits));
      return saved ? `Saved ${issueId}` : `${issueId} wasn't changed, so nothing was saved`;
    });
  }

  async function openAgent(issueId, { sessionId, worktree }) {
    if (sessionId) {
      const { created } = await tabs.openAgent(issueId, worktree, sessionId);
      return created ? `Opened the agent for ${issueId} in a new tab` : `${issueId} is already open in its tab`;
    }
    const focused = await tabs.focusWorktree(issueId, worktree);
    return focused ? `${issueId} is already open in its tab` : `The session for ${issueId} is open in another terminal`;
  }

  const startIssue = (issue) => {
    const { root } = state.repository;
    const issueId = issue.id;
    return work(`Preparing the worktree for ${issueId}…`, async () => {
      if (!(await refreshAgents())) return;
      const agent = state.agents.get(issue.branch);
      if (agent) return openAgent(issueId, agent);
      const tabCommand = command ?? (await tracker.startCommand(root));
      const { path } = await tracker.openWorktree(root, issueId);
      const { created } = await tabs.openIssue(issueId, path, tabCommand);
      return created ? `Started ${issueId} in a new tab` : `${issueId} is already open in its tab`;
    });
  };

  async function openDetail(issueId) {
    listScroll = state.scroll;
    select({ issueId });
    Object.assign(state, { detail: { issueId, issue: null }, scroll: 0, notice: null });
    paint();
    const { repository, detail } = state;
    try {
      detail.issue = await tracker.showIssue(repository.root, issueId);
    } catch (error) {
      if (state.detail !== detail) return;
      Object.assign(state, { detail: null, scroll: listScroll, notice: { tone: "error", text: error.message } });
    }
    paint();
  }

  function closeDetail() {
    Object.assign(state, { detail: null, scroll: listScroll });
    paint();
  }

  function showMenu(menu) {
    scrollBehindMenu = state.scroll;
    Object.assign(state, { menu, scroll: 0 });
    paint();
  }

  function closeMenu() {
    Object.assign(state, { menu: null, scroll: scrollBehindMenu });
    paint();
  }

  function openMenu(property, values) {
    const issue = activeIssue(state);
    if (!issue || state.working) return;
    showMenu({ issueId: issue.id, property, values, selected: Math.max(0, values.indexOf(issue[property])) });
  }

  const openStatusMenu = () => openMenu("status", STATUSES);
  const openPriorityMenu = () => state.prioritized && openMenu("priority", PRIORITY_VALUES);

  const labelMenu = createLabelMenu({ state, tracker, work, paint, notify, showMenu, closeMenu });

  function openLabelMenu() {
    const issue = activeIssue(state);
    if (issue && !state.working) return labelMenu.open(issue);
  }

  function openAgentOrAskToStart() {
    const issue = activeIssue(state);
    if (!tabs || !issue || state.working) return;
    return showProgress(`Looking for an agent on ${issue.id}…`, async () => {
      if (!(await refreshAgents())) return;
      const agent = state.agents.get(issue.branch);
      if (agent) return openAgent(issue.id, agent);
      if (activeLeftover(state)?.id === issue.id) return `${issue.id} is finished and has no agent to open`;
      state.confirm = {
        question: `Start work on ${issue.id}?`,
        action: "start",
        accept: () => startIssue(issue),
      };
    });
  }

  function askToCleanUp() {
    const issue = activeLeftover(state);
    if (!issue || state.working) return;
    const { repository } = state;
    return showProgress(`Checking the worktree of ${issue.id}…`, async () => {
      const leftover = await tracker.inspectLeftover(repository.root, issue.id);
      if (!isCurrent(repository)) return;
      if (leftover.problems.length) {
        refreshLeftovers();
        throw errorListing(`${issue.id} can't be cleaned up, so nothing was removed:`, leftover.problems);
      }
      state.confirm = {
        question: `Clean up ${issue.id}? This removes:`,
        items: leftover.removals,
        action: "clean up",
        accept: () => cleanUp(repository, leftover),
      };
    });
  }

  const cleanUp = (repository, { issue, path, main, removals }) =>
    work(`Cleaning up ${issue.id}…`, async () => {
      if (isInside(repository.root, path)) await followFolder(main);
      const { removed, problems } = await tracker.cleanUpLeftover(main, issue.id, removals);
      if (!removed.length) throw errorListing(`${issue.id} wasn't cleaned up:`, problems);
      removedWorktree = path;
      if (isCurrent(repository)) forgetLeftover(issue.id);
      if (problems.length) throw errorListing(`Removed the worktree of ${issue.id}, but not everything:`, problems);
      return `Cleaned up ${issue.id}`;
    });

  // Drops a check under way too, which could have seen the worktree before it was removed.
  function forgetLeftover(issueId) {
    leftoversCheck = null;
    state.leftovers = state.leftovers.filter(({ issue }) => issue.id !== issueId);
    if (state.detail?.issueId === issueId) closeDetail();
    keepSelectionListed();
  }

  function moveSelection(step) {
    const rows = selectableRows(listedGroups(state));
    const index = rows.findIndex(isSelected);
    const next = rows[Math.max(0, Math.min(rows.length - 1, index + step))];
    if (next) select(next);
    paint();
  }

  function toggleGroup(isToggled) {
    const group = listedGroups(state).find(isToggled);
    if (!group) return;
    if (group.collapsed) {
      state.collapsedGroups.delete(group.id);
      select({ issueId: group.issues[0].id });
    } else {
      state.collapsedGroups.add(group.id);
      select({ groupId: group.id });
    }
    paint();
  }

  const toggleSelectedGroup = () =>
    toggleGroup((group) => group.id === state.selectedGroupId || holdsSelectedIssue(group));

  function moveMenu(step) {
    const { menu } = state;
    menu.selected = Math.max(0, Math.min(menu.values.length - 1, menu.selected + step));
    paint();
  }

  function scrollBy(step) {
    state.scroll = Math.max(0, state.scroll + step);
    paint();
  }

  const shared = {
    s: openStatusMenu,
    p: openPriorityMenu,
    t: openLabelMenu,
    e: editText,
    w: openAgentOrAskToStart,
    c: askToCleanUp,
    r: refresh,
    q: quit,
  };
  const steps = (move, page) => ({
    up: () => move(-1),
    k: () => move(-1),
    wheelup: () => move(-1),
    down: () => move(1),
    j: () => move(1),
    wheeldown: () => move(1),
    pageup: () => move(-page()),
    pagedown: () => move(page()),
  });
  const chooseSelected = () => setProperty(state.menu, state.menu.values[state.menu.selected]);
  const openSelected = () => (state.selectedId ? openDetail(state.selectedId) : toggleSelectedGroup());
  const setupChoice = { ...steps(setup.move, () => 5), enter: () => setup.choose(), r: refresh, q: quit };
  const screenful = () => Math.max(1, frame.room - 1);
  const scrollText = steps(scrollBy, screenful);
  const KEYS = {
    list: {
      ...shared,
      ...steps(moveSelection, () => 5),
      " ": toggleSelectedGroup,
      enter: openSelected,
      right: openSelected,
      l: openSelected,
    },
    detail: {
      ...shared,
      ...scrollText,
      escape: closeDetail,
      left: closeDetail,
      h: closeDetail,
    },
    menu: {
      ...steps(moveMenu, () => state.menu.values.length),
      enter: chooseSelected,
      escape: closeMenu,
      q: closeMenu,
    },
    labels: {
      ...steps(labelMenu.move, screenful),
      " ": () => labelMenu.toggle(),
      n: labelMenu.startTyping,
      enter: labelMenu.save,
      escape: closeMenu,
      q: closeMenu,
    },
    trackers: setupChoice,
    teams: { ...setupChoice, escape: setup.back },
    problem: { ...scrollText, escape: setup.back, r: refresh, q: quit },
  };

  function answerConfirm(key) {
    const { confirm } = state;
    state.confirm = null;
    if (key === "y") return confirm.accept();
    paint();
  }

  function press(key) {
    if (key === "interrupt") return quit();
    const mode = modeOf(state);
    if (mode === "confirm") return answerConfirm(key);
    if (mode === "typing") return labelMenu.type(key);
    return KEYS[mode][key]?.();
  }

  function click(row) {
    if (state.confirm) return answerConfirm(null);
    const target = frame.lines[row]?.target;
    if (target?.issueId) return openDetail(target.issueId);
    if (target?.groupId) return toggleGroup(({ id }) => id === target.groupId);
    if (target?.value !== undefined) return setProperty(state.menu, target.value);
    if (target?.label !== undefined) return labelMenu.toggle(target.label);
    if (target?.option !== undefined) return setup.choose(target.option);
  }

  async function start() {
    seenChange = await tracker.lastChange();
    await followFolder(currentFolder);
    await refreshAgents();
  }

  function resize(nextSize) {
    size = nextSize;
    paint();
  }

  function setBackground(brightness) {
    const tints = tintsFor(brightness);
    if (isDeepStrictEqual(tints, state.tints)) return;
    state.tints = tints;
    paint();
  }

  const unfinishedAction = () => (state.working ? state.notice?.text : null);
  const actionsFinished = () => latestAction;

  // Stops drawing and says that no issue is open, unless another panel is the one showing.
  function close() {
    closed = true;
    if (visible && shownIssue()) publisher.show(null);
    return publisher.settled();
  }

  return {
    state,
    start,
    tick,
    press,
    click,
    resize,
    setBackground,
    unfinishedAction,
    actionsFinished,
    close,
    published: publisher.settled,
  };
}
