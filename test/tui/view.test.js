import assert from "node:assert/strict";
import { test } from "node:test";
import { width } from "../../cli/tui/text.js";
import { tintsFor } from "../../cli/tui/tints.js";
import { render } from "../../cli/tui/view.js";
import { issue, plain } from "../support/tui.js";

const state = (fields) => ({
  folder: "/web",
  repository: { name: "web" },
  issues: null,
  leftovers: [],
  agents: new Map(),
  hasAdapter: true,
  collapsedGroups: new Set(),
  selectedId: null,
  selectedGroupId: null,
  detail: null,
  menu: null,
  confirm: null,
  setup: null,
  notice: null,
  scroll: 0,
  ...fields,
});

test("every frame fills the pane exactly and no line is wider than it", () => {
  const issues = Array.from({ length: 30 }, (_, index) =>
    issue(`#${index}`, {
      title: "界 a fairly long title that has to wrap",
      labels: ["design", "content"],
      branch: `${index}-branch`,
    }),
  );
  const agents = new Map([
    ["1-branch", { activity: "working" }],
    ["29-branch", { activity: "waiting" }],
  ]);
  const states = [
    state(),
    state({ issues, selectedId: "#29" }),
    state({ issues, selectedId: "#29", agents }),
    state({ issues, selectedId: "#0", agents }),
    state({ agents, detail: { issueId: "#1", issue: issues[1] } }),
    state({
      issues,
      detail: { issueId: "#1", issue: { ...issues[1], body: "# Goal\n\n  - item\n\n" + "x".repeat(90) } },
    }),
    state({ issues, menu: { issueId: "#1", property: "status", values: ["todo", "done"], selected: 1 } }),
    state({
      issues,
      menu: {
        property: "labels",
        issueId: "#1",
        names: ["界 a label with a long name", "bug"],
        saved: [],
        on: new Set(["bug"]),
        groups: {},
        takesNew: true,
        typed: "界 a new label with a long name",
        selected: 0,
      },
    }),
    state({ issues, selectedId: "#1", confirm: { question: "Start work on #1?", action: "start" } }),
    state({
      issues,
      leftovers: [{ issue: issue("#99", { status: "done" }), problems: ["The worktree has uncommitted files."] }],
      selectedId: "#99",
      confirm: {
        question: "Clean up #99?",
        items: [`worktree /${"long".repeat(40)}`, "branch 99"],
        action: "clean up",
      },
    }),
    state({ repository: null }),
    state({ setup: { teams: null, selected: 2, problem: null } }),
    state({ setup: { teams: [{ key: "ENG", name: "界 a team with a long name" }], selected: 0, problem: null } }),
    state({ setup: { problem: { message: "No API key", details: "Create one.\n" + "x".repeat(90) } } }),
    state({ repository: null, folder: `/${"long".repeat(40)}/界 folder` }),
  ];
  for (const columns of [12, 36, 100]) {
    for (const rows of [3, 10, 40]) {
      for (const each of states) {
        const lines = render(each, { columns, rows }).lines.map(({ text }) => plain([text]));
        assert.equal(lines.length, rows);
        for (const line of lines) assert.ok(width(line) <= columns, `${columns} columns: ${line}`);
      }
    }
  }
});

test("the header names the repository, its tracker and the open issue, whose ID stays when they don't all fit", () => {
  const header = (fields, columns = 40) => plain([render(state(fields), { columns, rows: 10 }).lines[0].text]);
  const detail = { issueId: "#12", issue: null };
  assert.equal(header({ trackerKind: "beads" }), "web › Beads");
  assert.equal(header({ trackerKind: null }), "web");
  assert.equal(header({ trackerKind: "beads", detail }), "web › Beads · #12");
  assert.equal(header({ trackerKind: "beads", detail }, 12), "web ›… · #12");
});

test("the selected issue scrolls into view", () => {
  const issues = Array.from({ length: 30 }, (_, index) => issue(`#${index}`));
  const { lines } = render(state({ issues, selectedId: "#29" }), { columns: 36, rows: 14 });
  assert.ok(lines.some(({ target }) => target?.issueId === "#29"));
});

test("a selected heading is highlighted across the pane and scrolls into view", () => {
  const issues = Array.from({ length: 30 }, (_, index) => issue(`#${index}`));
  issues.push(issue("#30", { status: "backlog" }));
  const collapsed = { collapsedGroups: new Set(["backlog"]), selectedGroupId: "backlog" };
  const { lines } = render(state({ issues, ...collapsed }), { columns: 36, rows: 14 });
  const heading = lines.find(({ target }) => target?.groupId === "backlog");
  assert.equal(plain([heading.text]), "▸ ◌ Backlog  1".padEnd(36));
  assert.ok(heading.text.startsWith("\x1b[7m"));
});

const listRows = (fields, columns = 36) =>
  render(state(fields), { columns, rows: 60 }).lines.filter(({ target }) => target?.issueId);
const issueRows = (fields, columns) => listRows(fields, columns).map(({ text }) => plain([text]).trimEnd());

test("every line of the selected issue is highlighted across the pane, around its colors", () => {
  const issues = [
    issue("#1", { title: "界界 one two three", priority: 1, labels: ["design"], branch: "1-search" }),
    issue("#2", { blockedBy: ["#1"] }),
  ];
  const agents = new Map([["1-search", { activity: "waiting" }]]);
  const rows = listRows({ issues, selectedId: "#1", agents }, 20).filter(({ target }) => target.issueId === "#1");
  assert.equal(rows.length, 4);
  for (const { text } of rows) {
    assert.equal(width(plain([text])), 20);
    assert.ok(text.startsWith("\x1b[7m"));
    assert.doesNotMatch(text, /\x1b\[0m(?!\x1b\[7m|$)/);
  }
  for (const colored of ["\x1b[36m○", "\x1b[34m#1", "\x1b[31m▂▄▆█", "\x1b[33m●"])
    assert.ok(rows[0].text.includes(colored), JSON.stringify(rows[0].text));
});

test("headings and the selection stand out with tints on any background, without them and without color", () => {
  const issues = [issue("#1", { status: "in-progress", priority: 1 }), issue("#2")];
  const looks = [0, 0.1, 0.45, 0.55, 0.9, 1].map((brightness) => ({ tints: tintsFor(brightness) }));
  for (const look of [...looks, { tints: null }, { tints: null, noColor: true }]) {
    const { lines } = render(state({ issues, selectedId: "#2", ...look }), { columns: 36, rows: 40 });
    const fillOf = (shown) =>
      lines.find(({ text }) => plain([text]).includes(shown)).text.match(/^\x1b\[([\d;]+)m/)?.[1];
    const [inProgress, unselected, todo, selected] = ["In progress", "Title of #1", "Todo", "Title of #2"].map(fillOf);
    assert.equal(unselected, undefined);
    assert.ok(inProgress && todo && selected);
    assert.notEqual(selected, todo);
    assert.notEqual(selected, inProgress);
    if (look.tints) assert.notEqual(inProgress, todo);
    if (look.noColor) for (const { text } of lines) assert.doesNotMatch(text, /\x1b\[[34]\d/);
  }
});

test("an issue's first line has its status, ID, priority and labels, with its agent at the right", () => {
  const issues = [
    issue("#1", { status: "in-progress", priority: 2, labels: ["design", "content"], branch: "1-search" }),
    issue("#2", { status: "in-progress", labels: ["design"] }),
  ];
  const agents = new Map([["1-search", { activity: "working" }]]);
  const firstLines = (columns) => issueRows({ issues, agents }, columns).filter((text) => text.includes("◐"));
  assert.deepEqual(firstLines(44), [`${"  ◐ #1 ▂▄▆ design · content".padEnd(35)}● working`, "  ◐ #2 design"]);
  assert.match(firstLines(28)[0], /^ {2}◐ #1 ▂▄▆ desi.*… ● working$/);
  assert.match(firstLines(12)[0], /^ {2}◐ #1.*●$/);
});

test("statuses and priorities are told apart without color", () => {
  const firstLine = (fields) => issueRows({ issues: [issue("#1", fields)] })[0];
  const drawn = [
    ...["triage", "backlog", "todo", "in-progress", "in-review", "merging"].map((status) => firstLine({ status })),
    ...[1, 2, 3, 4].map((priority) => firstLine({ priority })),
  ];
  assert.equal(new Set(drawn).size, drawn.length);
});

test("an issue names the unfinished issues it blocks", () => {
  const issues = [
    issue("#1"),
    issue("#2", { blockedBy: ["#1"] }),
    issue("#3", { blockedBy: ["#1"], status: "done" }),
    issue("#4", { blockedBy: ["#1"] }),
  ];
  const blocking = issueRows({ issues }).filter((text) => text.includes("Blocking"));
  assert.deepEqual(blocking, ["    Blocking #2, #4"]);
});

test("a finished issue's reasons for keeping its worktree are listed under it", () => {
  const leftovers = [{ issue: issue("#9", { status: "done" }), problems: ["It has uncommitted files."] }];
  assert.deepEqual(issueRows({ issues: [], leftovers }), [
    "  ✓ #9",
    "    Title of #9",
    "    It has uncommitted files.",
  ]);
});

test("no line of the list is wider than the pane, however narrow", () => {
  const long = { title: "界界界 " + "x".repeat(90), labels: ["界 design", "content", "bug"], priority: 1 };
  const issues = ["a-very-long-repository-name-in-beads-a1b", "#2", "界界界界"].map((id, index) =>
    issue(id, { ...long, branch: String(index), status: "in-progress" }),
  );
  issues.push(issue("#4", { blockedBy: issues.map(({ id }) => id) }));
  const leftovers = [{ issue: issue("#99", { status: "done" }), problems: ["It has uncommitted files."] }];
  const agents = new Map(issues.map(({ branch }) => [branch, { activity: "working" }]));
  for (let columns = 2; columns <= 80; columns += 1) {
    for (const selectedId of [null, issues[0].id]) {
      const { lines } = render(state({ issues, leftovers, agents, selectedId }), { columns, rows: 90 });
      for (const { text } of lines) assert.ok(width(plain([text])) <= columns, `${columns} columns: ${plain([text])}`);
    }
  }
});

test("escape sequences in an issue or a folder's name are not drawn", () => {
  const hostile = issue("#1", { title: "a\x1b[2Jb", body: "c\x1b]52;c;eA==\x07d", comments: [] });
  const list = render(state({ issues: [hostile] }), { columns: 36, rows: 20 });
  const detail = render(state({ detail: { issueId: "#1", issue: hostile } }), { columns: 36, rows: 20 });
  const folder = render(state({ repository: null, folder: "/e\x1b[2J\x07f" }), { columns: 36, rows: 20 });
  assert.match(plain(folder.lines.map(({ text }) => text)), /^\/ef isn't/m);
  for (const { text } of [...list.lines, ...detail.lines, ...folder.lines])
    assert.doesNotMatch(text, /\x1b(?!\[[\d;]*m)/);
});

const footerLines = (fields, columns) => {
  const lines = render(state(fields), { columns, rows: 40 }).lines.map(({ text }) => text);
  return lines.slice(lines.findLastIndex((text) => plain([text]).startsWith("─")) + 1);
};
const hints = (fields, columns) => plain(footerLines(fields, columns)).split("\n");
const list = { issues: [issue("#1")], selectedId: "#1" };

test("the list's hints line up in as many columns as fit", () => {
  assert.deepEqual(hints(list, 36), [
    "↑↓    select    enter open",
    "space collapse  s     status",
    "t     labels    e     edit",
    "w     start     r     refresh",
    "q     close",
  ]);
  assert.deepEqual(hints(list, 94), [
    "↑↓ select  enter open  space collapse  s status  t labels  e edit  w start  r refresh  q close",
  ]);
  assert.equal(hints(list, 93).length, 2);
});

test("a hint's key is bold and its action dim", () => {
  assert.ok(footerLines(list, 60)[0].startsWith("\x1b[1m↑↓\x1b[0m \x1b[2mselect\x1b[0m  \x1b[1menter\x1b[0m"));
});

test("an open issue, the status menu and the start confirmation use the same grid", () => {
  const detail = { issueId: "#1", issue: issue("#1") };
  assert.deepEqual(hints({ detail }, 36), [
    "↑↓ scroll   esc back   s status",
    "t  labels   e   edit   w start",
    "r  refresh  q   close",
  ]);
  assert.deepEqual(hints({ ...list, menu: { issueId: "#1", property: "status", values: ["todo"], selected: 0 } }, 24), [
    "↑↓  select  enter set",
    "esc cancel",
  ]);
  assert.deepEqual(hints({ ...list, confirm: { question: "Start work on #1?", action: "start" } }, 24).slice(1), [
    "y             start",
    "any other key cancel",
  ]);
});

test("a pane too narrow to line up the hints splits only those wider than it", () => {
  assert.deepEqual(hints(list, 10), [
    "↑↓ select",
    "enter open",
    "space",
    "collapse",
    "s status",
    "t labels",
    "e edit",
    "w start",
    "r refresh",
    "q close",
  ]);
  assert.deepEqual(hints({ ...list, confirm: { question: "Start work on #1?", action: "start" } }, 14).slice(-3), [
    "y start",
    "any other key",
    "cancel",
  ]);
});

const propertyLines = (fields, columns) => {
  const opened = issue("#1", { title: "Title", body: "Body", ...fields });
  const lines = render(state({ detail: { issueId: "#1", issue: opened } }), { columns, rows: 40 }).lines;
  const texts = lines.map(({ text }) => text);
  const headingAt = (name) => texts.indexOf(`\x1b[2m${name}\x1b[0m`);
  return texts.slice(headingAt("PROPERTIES") + 1, headingAt("DESCRIPTION") - 1);
};

test("an open issue's properties line up after the longest name shown, with dim names and colored icons and IDs", () => {
  assert.deepEqual(propertyLines({ assignee: "Sam", blocks: ["#3", "#4"] }, 36), [
    "\x1b[2mStatus\x1b[0m   \x1b[36m○\x1b[0m Todo",
    "\x1b[2mAssignee\x1b[0m Sam",
    "\x1b[2mBlocking\x1b[0m \x1b[34m#3\x1b[0m, \x1b[34m#4\x1b[0m",
  ]);
  assert.equal(plain(propertyLines({ blockedBy: ["#2"] }, 36)), "Status     ○ Todo\nBlocked by #2");
});

test("an open issue shows its ID above its title, then every property it has a value for", () => {
  const opened = issue("#1", {
    title: "Title",
    status: "in-progress",
    priority: 2,
    creator: "Kevin",
    branch: "1-title",
    body: "Body",
    comments: [{ author: "Sam", created: "2026-01-02", body: "Reply" }],
  });
  const agents = new Map([["1-title", { activity: "working" }]]);
  const { lines } = render(state({ agents, detail: { issueId: "#1", issue: opened } }), { columns: 36, rows: 40 });
  assert.deepEqual(
    plain(lines.map(({ text }) => text))
      .split("\n")
      .slice(2, 19),
    [
      "#1",
      "Title",
      "",
      "PROPERTIES",
      "Status     ◐ In progress",
      "Agent      ● working",
      "Priority   ▂▄▆ High",
      "Created by Kevin",
      "Branch     1-title",
      "",
      "DESCRIPTION",
      "Body",
      "",
      "COMMENTS",
      "Sam · 2026-01-02",
      "Reply",
      "",
    ],
  );
});

test("a property's value that wraps continues where the value starts", () => {
  assert.equal(
    plain(propertyLines({ labels: ["design", "content", "界界"] }, 16)),
    ["Status ○ Todo", "Labels design,", "       content,", "       界界"].join("\n"),
  );
});

test("a pane too narrow for a value beside the longest name puts values under their names", () => {
  assert.equal(plain(propertyLines({ blockedBy: ["#12", "#345"] }, 12)), "Status\n○ Todo\nBlocked by\n#12, #345");
});

const bodyLines = (body, columns) => {
  const opened = issue("#1", { title: "Title", body: `Start\n${body}\nEnd` });
  const { lines } = render(state({ detail: { issueId: "#1", issue: opened } }), { columns, rows: 60 });
  const texts = lines.map(({ text }) => plain([text]));
  return texts.slice(texts.indexOf("Start") + 1, texts.indexOf("End"));
};

test("list markers are drawn as bullets and checkboxes, and numbers are kept", () => {
  assert.deepEqual(bodyLines("- one\n* two\n+ three\n- [ ] open\n* [x] done\n+ [X] done\n1. first\n12) twelfth", 36), [
    "• one",
    "• two",
    "• three",
    "☐ open",
    "☑ done",
    "☑ done",
    "1. first",
    "12) twelfth",
  ]);
});

test("text that only resembles a list item is drawn as typed", () => {
  const body = "-one\n---\n- [y] maybe\n- [x](link)\n1.5 times";
  assert.deepEqual(bodyLines(body, 36), ["-one", "---", "• [y] maybe", "• x (link)", "1.5 times"]);
});

test("a wrapped item continues where its text starts", () => {
  assert.deepEqual(bodyLines("- one two three\n- [ ] one two three\n10. one two three", 12), [
    "• one two",
    "  three",
    "☐ one two",
    "  three",
    "10. one two",
    "    three",
  ]);
});

test("a nested item keeps its indent", () => {
  assert.deepEqual(bodyLines("- one\n  - [ ] two three four\n\t- five", 14), [
    "• one",
    "  ☐ two three",
    "    four",
    "  • five",
  ]);
});

test("no list item is wider than the pane", () => {
  const items = ["- 界界界界界界", `- [x] ${"x".repeat(40)}`, "1234567890123. one two", "99999. one two", "- "];
  for (const columns of [12, 13, 36]) {
    for (const indent of ["", "  ", "            "]) {
      for (const item of items) {
        for (const text of bodyLines(indent + item, columns))
          assert.ok(width(text) <= columns, `${columns} columns: ${text}`);
      }
    }
  }
});

test("lines in a fenced code block are drawn as typed beside a gutter, without the fences", () => {
  const body = "```sh\n- one\n~~~\n- [ ] two\n```\n- three\n- ~~~~\n  - four\n  ~~~\n  - five\n  ~~~~\n- six";
  assert.deepEqual(bodyLines(body, 36), [
    "│ - one",
    "│ ~~~",
    "│ - [ ] two",
    "• three",
    "• ",
    "  │ - four",
    "  │ ~~~",
    "  │ - five",
    "• six",
  ]);
});

test("only lines outside a fenced code block are drawn as headings, in descriptions and comments", () => {
  const code = ["# one", "## two", "### three", "#### four", "##### five", "###### six"];
  for (const fence of ["```", "~~~"]) {
    const text = ["# Before", fence, ...code, fence, "## After"].join("\n");
    const heading = (name) => `\x1b[1m\x1b[4m${name}\x1b[0m\x1b[0m`;
    const drawnCode = code.map((row) => `\x1b[2m│ \x1b[0m\x1b[36m${row}\x1b[0m`);
    const expected = [heading("Before"), ...drawnCode, heading("After")];
    const comment = { author: "Sam", created: "2026-01-02", body: text };
    for (const fields of [{ body: text }, { body: "Body", comments: [comment] }]) {
      const opened = issue("#1", { title: "Title", ...fields });
      const { lines } = render(state({ detail: { issueId: "#1", issue: opened } }), { columns: 36, rows: 60 });
      const texts = lines.map((line) => line.text);
      const start = texts.findIndex((each) => plain([each]).endsWith("Before"));
      assert.deepEqual(texts.slice(start, start + expected.length), expected);
    }
  }
});

test("control characters around a list marker are not drawn", () => {
  assert.deepEqual(bodyLines("\x1b[2J- \x07[x] a\x1b]52;c;eA==\x07b", 36), ["☑ ab"]);
});
