import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { linearTracker } from "../core/trackers/linear.js";
import { forgetLookups } from "../core/lookups.js";
import { saveLinearKeyFile } from "./support/linear-key.js";
import { createRepository, temporaryFolder } from "./support/repository.js";

beforeEach(() => {
  saveLinearKeyFile("lin_api_test");
  forgetLookups();
});

const issueNode = (identifier, title, description) => ({
  id: `uuid-${identifier}`,
  identifier,
  title,
  description,
  priority: 0,
  sortOrder: 0,
  branchName: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  dueDate: null,
  url: `https://linear.app/acme/issue/${identifier}`,
  slaBreachesAt: null,
  assignee: null,
  delegate: null,
  creator: null,
  state: { type: "triage", name: "Triage" },
  team: { id: "team-cal" },
  project: null,
  labels: { nodes: [] },
  inverseRelations: { nodes: [] },
  attachments: { nodes: [] },
});

test("searches the team's open issues in every status, triage and backlog included, for any of the words", async (t) => {
  const issueFilters = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { query, variables } = JSON.parse(options.body);
    let data = { team: { name: "Calendar", projects: { nodes: [] } } };
    if (query.includes("issues(")) {
      issueFilters.push(variables.filter);
      const nodes = [issueNode("CAL-1", "Poll less", "Search the team"), issueNode("CAL-2", "Unrelated", "")];
      data = { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } };
    }
    return { status: 200, ok: true, text: async () => JSON.stringify({ data }) };
  });
  const repository = createRepository(temporaryFolder(t), { name: "calendar" });
  const tracker = await linearTracker({ root: repository, on: null }, { team: "CAL" });

  const found = await tracker.search(["search", "team", "a"]);

  assert.deepEqual(
    found.map((issue) => [issue.id, issue.status, issue.body]),
    [["CAL-1", "triage", "Search the team"]],
  );
  assert.deepEqual(issueFilters, [
    {
      and: [
        { team: { key: { eq: "CAL" } } },
        { state: { type: { nin: ["completed", "canceled", "duplicate"] }, name: { notContainsIgnoreCase: "merged" } } },
        {
          or: [
            { title: { containsIgnoreCase: "search" } },
            { description: { containsIgnoreCase: "search" } },
            { title: { containsIgnoreCase: "team" } },
            { description: { containsIgnoreCase: "team" } },
          ],
        },
      ],
    },
  ]);
});
