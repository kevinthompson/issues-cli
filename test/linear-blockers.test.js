import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { linearTracker } from "../core/trackers/linear.js";
import { forgetLookups } from "../core/lookups.js";
import { saveLinearKeyFile } from "./support/linear-key.js";
import { temporaryFolder } from "./support/repository.js";

const TODO = { type: "unstarted", name: "Todo" };
const DONE = { type: "completed", name: "Done" };

const issueNode = (number, relations = []) => ({
  id: `uuid-${number}`,
  identifier: `WEB-${number}`,
  title: `Issue ${number}`,
  team: { id: "team-1" },
  state: TODO,
  labels: { nodes: [] },
  inverseRelations: { nodes: [] },
  relations: { nodes: relations },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  description: "",
  attachments: { nodes: [] },
  comments: { nodes: [] },
});

// WEB-1 blocks the unfinished WEB-2 and the finished WEB-4, and is blocked by WEB-3 through relation-31; WEB-404
// isn't an issue. Each mutation is recorded.
async function trackerWith(t) {
  const mutations = [];
  const blocks = (number, state) => ({ type: "blocks", relatedIssue: { identifier: `WEB-${number}`, state } });
  const issues = {
    "WEB-1": issueNode(1, [blocks(2, TODO), blocks(4, DONE), { type: "related", relatedIssue: issueNode(5) }]),
    "WEB-2": issueNode(2),
    "WEB-3": issueNode(3),
  };
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { query, variables } = JSON.parse(options.body);
    let data;
    if (query.startsWith("mutation")) {
      mutations.push({ mutation: /\{ (\w+)\(/.exec(query)[1], ...variables });
      data = {};
    } else if (query.includes("inverseRelations(first: 100)")) {
      const relation = (id, type, number) => ({ id, type, issue: { id: `uuid-${number}` } });
      data = {
        issue: { inverseRelations: { nodes: [relation("relation-31", "blocks", 3), relation("r", "related", 2)] } },
      };
    } else if (query.includes("issue(id")) data = { issue: issues[variables.id] ?? null };
    else data = { team: { name: "Web", projects: { nodes: [] } } };
    return { status: 200, ok: true, text: async () => JSON.stringify({ data }) };
  });
  const tracker = await linearTracker({ root: temporaryFolder(t), on: null }, { team: "WEB" });
  return { tracker, mutations, issue: await tracker.get("WEB-1") };
}

beforeEach(() => {
  saveLinearKeyFile("lin_api_test");
  forgetLookups();
});

test("get reads the unfinished issues an issue blocks", async (t) => {
  const { issue } = await trackerWith(t);
  assert.deepEqual(issue.blocks, ["WEB-2"]);
});

test("adds a blocking relation and deletes the one a blocker is removed by", async (t) => {
  const { tracker, mutations, issue } = await trackerWith(t);
  await tracker.update(issue, { addBlockers: ["WEB-2"], removeBlockers: ["WEB-3"] });
  assert.deepEqual(mutations, [
    { mutation: "issueRelationCreate", input: { issueId: "uuid-2", relatedIssueId: "uuid-1", type: "blocks" } },
    { mutation: "issueRelationDelete", id: "relation-31" },
  ]);
});

test("refuses an issue Linear can't find or one that doesn't block it, changing nothing", async (t) => {
  const { tracker, mutations, issue } = await trackerWith(t);
  await assert.rejects(
    tracker.update(issue, { addBlockers: ["WEB-2", "WEB-404"], removeBlockers: ["WEB-3"] }),
    /Linear has no issue WEB-404/,
  );
  await assert.rejects(tracker.update(issue, { removeBlockers: ["WEB-3", "WEB-2"] }), /WEB-1 isn't blocked by WEB-2/);
  assert.deepEqual(mutations, []);
});
