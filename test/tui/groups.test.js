import assert from "node:assert/strict";
import { test } from "node:test";
import { openGroups } from "../../cli/tui/groups.js";
import { issue } from "../support/tui.js";

test("unstarted issues with an unfinished blocker are grouped as blocked", () => {
  const groups = openGroups([
    issue("A-1", { status: "todo", blockedBy: ["A-2"] }),
    issue("A-2", { status: "in-progress", blockedBy: ["A-3"] }),
    issue("A-3", { status: "backlog" }),
  ]);
  assert.deepEqual(
    groups.map(({ label, issues }) => [label, issues.map(({ id }) => id)]),
    [
      ["In progress", ["A-2"]],
      ["Backlog", ["A-3"]],
      ["Blocked", ["A-1"]],
    ],
  );
});

test("issues sort by priority with none last, then by number", () => {
  const [group] = openGroups([issue("#10"), issue("#9"), issue("#3", { priority: 4 }), issue("#4", { priority: 1 })]);
  assert.deepEqual(
    group.issues.map(({ id }) => id),
    ["#4", "#3", "#9", "#10"],
  );
});
