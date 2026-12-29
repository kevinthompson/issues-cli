import assert from "node:assert/strict";
import { test } from "node:test";
import { width } from "../../cli/tui/text.js";
import { render } from "../../cli/tui/view.js";
import { issue, plain } from "../support/tui.js";

const state = (fields) => ({
  folder: "/web",
  repository: { name: "web" },
  issues: null,
  leftovers: [],
  agents: new Map(),
  hasAdapter: true,
  selectedId: null,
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
    state({ issues, menu: { issueId: "#1", statuses: ["todo", "done"], selected: 1 } }),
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

test("every line of the selected issue is highlighted across the pane and acts on it", () => {
  const issues = [issue("#1", { title: "界界 one two three" }), issue("#2", { title: "界界 one two three" })];
  const { lines } = render(state({ issues, selectedId: "#1" }), { columns: 16, rows: 40 });
  const highlighted = lines.filter(({ text }) => text.startsWith("\x1b[7m"));
  assert.equal(highlighted.length, 3);
  assert.deepEqual(
    highlighted,
    lines.filter(({ target }) => target?.issueId === "#1"),
  );
  for (const { text } of highlighted) {
    assert.match(text, /^\x1b\[7m[^\x1b]*\x1b\[0m$/);
    assert.equal(width(plain([text])), 16);
  }
});

test("an agent's activity keeps the selected issue highlighted across the pane", () => {
  const issues = [issue("#1", { branch: "1-search", labels: ["design"] })];
  const agents = new Map([["1-search", { activity: "waiting" }]]);
  const { lines } = render(state({ issues, selectedId: "#1", agents }), { columns: 36, rows: 40 });
  const { text } = lines.find(({ target }) => target?.issueId === "#1");
  assert.equal(plain([text]), " #1 · ● waiting · design".padEnd(36));
  assert.match(text, /^(\x1b\[7(;\d+)?m[^\x1b]+\x1b\[0m)+$/);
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
  assert.deepEqual(hints(list, 36), ["↑↓ select  enter open     s status", "w  start   r     refresh  q close"]);
  assert.deepEqual(hints(list, 60), ["↑↓ select  enter open  s status  w start  r refresh  q close"]);
  assert.equal(hints(list, 59).length, 2);
});

test("a hint's key is bold and its action dim", () => {
  assert.ok(footerLines(list, 60)[0].startsWith("\x1b[1m↑↓\x1b[0m \x1b[2mselect\x1b[0m  \x1b[1menter\x1b[0m"));
});

test("an open issue, the status menu and the start confirmation use the same grid", () => {
  const detail = { issueId: "#1", issue: issue("#1") };
  assert.deepEqual(hints({ detail }, 36), ["↑↓ scroll  esc back     s status", "w  start   r   refresh  q close"]);
  assert.deepEqual(hints({ ...list, menu: { issueId: "#1", statuses: ["todo"], selected: 0 } }, 24), [
    "↑↓  select  enter set",
    "esc cancel",
  ]);
  assert.deepEqual(hints({ ...list, confirm: { question: "Start work on #1?", action: "start" } }, 24).slice(1), [
    "y             start",
    "any other key cancel",
  ]);
});

test("a pane too narrow to line up the hints splits only those wider than it", () => {
  assert.deepEqual(hints(list, 10), ["↑↓ select", "enter open", "s status", "w start", "r refresh", "q close"]);
  assert.deepEqual(hints({ ...list, confirm: { question: "Start work on #1?", action: "start" } }, 14).slice(-3), [
    "y start",
    "any other key",
    "cancel",
  ]);
});

const factLines = (fields, columns) => {
  const opened = issue("#1", { title: "Title", body: "Body", ...fields });
  const lines = render(state({ detail: { issueId: "#1", issue: opened } }), { columns, rows: 40 }).lines;
  const texts = lines.map(({ text }) => text);
  const titleEnd = texts.findIndex((text) => plain([text]) === "Title") + 2;
  return texts.slice(titleEnd, texts.indexOf("Body") - 1);
};

test("an open issue's facts line up after the longest name shown, with dim names and normal values", () => {
  assert.deepEqual(factLines({ assignee: "Sam", blocks: ["#3", "#4"] }, 36), [
    "\x1b[2mStatus\x1b[0m   Todo",
    "\x1b[2mAssignee\x1b[0m Sam",
    "\x1b[2mBlocks\x1b[0m   #3, #4",
  ]);
  assert.equal(plain(factLines({ blockedBy: ["#2"] }, 36)), "Status     Todo\nBlocked by #2");
});

test("a fact's value that wraps continues where the value starts", () => {
  assert.equal(
    plain(factLines({ labels: ["design", "content", "界界"] }, 16)),
    ["Status Todo", "Labels design,", "       content,", "       界界"].join("\n"),
  );
});

test("a pane too narrow for a value beside the longest name puts values under their names", () => {
  assert.equal(plain(factLines({ blockedBy: ["#12", "#345"] }, 12)), "Status\nTodo\nBlocked by\n#12, #345");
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
  const body = "-one\n---\n**bold** text\n- [y] maybe\n- [x](link)\n1.5 times";
  assert.deepEqual(bodyLines(body, 36), ["-one", "---", "**bold** text", "• [y] maybe", "• [x](link)", "1.5 times"]);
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

test("lines in a fenced code block are drawn as typed", () => {
  const body = "```sh\n- one\n~~~\n- [ ] two\n```\n- three\n- ~~~~\n  - four\n  ~~~\n  - five\n  ~~~~\n- six";
  assert.deepEqual(bodyLines(body, 36), [
    "```sh",
    "- one",
    "~~~",
    "- [ ] two",
    "```",
    "• three",
    "• ~~~~",
    "  - four",
    "  ~~~",
    "  - five",
    "  ~~~~",
    "• six",
  ]);
});

test("only lines outside a fenced code block are drawn as headings, in descriptions and comments", () => {
  const code = ["# one", "## two", "### three", "#### four", "##### five", "###### six"];
  for (const fence of ["```", "~~~"]) {
    const text = ["# Before", fence, ...code, fence, "## After"].join("\n");
    const expected = ["\x1b[1mBefore\x1b[0m", fence, ...code, fence, "\x1b[1mAfter\x1b[0m"];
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
