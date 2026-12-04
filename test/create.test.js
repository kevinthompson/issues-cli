import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { stubHost } from "./support/host.js";
import { saveLinearKeyFile } from "./support/linear-key.js";
import { createRepository, temporaryFolder } from "./support/repository.js";
import { forgetLookups } from "../core/lookups.js";
import { beadsTracker } from "../core/trackers/beads.js";
import { githubTracker } from "../core/trackers/github.js";
import { linearTracker } from "../core/trackers/linear.js";

const NEW_ISSUE = { title: "Add a thing", body: "The body" };

beforeEach(() => forgetLookups());

describe("GitHub", () => {
  const REPO = "owner/name";
  // REST IDs of the repository's issues by number; #9 is a pull request.
  const REST_IDS = { 3: "3003", 4: "4004" };

  // A tracker whose `gh` knows REST_IDS and the labels bug and enhancement, recording every request that changes
  // something.
  async function trackerWith(t) {
    const changes = [];
    const ok = (stdout) => ({ code: 0, stdout, stderr: "" });
    stubHost(t, {
      exec: async (command, args) => {
        if (command === "git") return { code: 1, stdout: "", stderr: "" };
        if (args[0] === "label") return ok(JSON.stringify([{ name: "bug" }, { name: "enhancement" }]));
        if (args[1] === "user") return ok("me\n");
        if (args[1] === "-X") {
          changes.push(args.slice(2));
          return ok(JSON.stringify({ number: 12, html_url: `https://github.com/${REPO}/issues/12` }));
        }
        const number = /issues\/(\d+)$/.exec(args[1])?.[1];
        if (number === "9") return ok("");
        return REST_IDS[number] ? ok(`${REST_IDS[number]}\n`) : { code: 1, stdout: "", stderr: "Not Found (HTTP 404)" };
      },
    });
    return { tracker: await githubTracker({ root: "/repository", on: null }, { repo: REPO }), changes };
  }

  test("creates the issue with its labels and the person assigned, then records its blockers by REST ID", async (t) => {
    const { tracker, changes } = await trackerWith(t);
    const created = await tracker.create({ ...NEW_ISSUE, labels: ["bug"], assignToMe: true, blockedBy: ["#3", "4"] });
    assert.deepEqual(created, { id: "#12", url: `https://github.com/${REPO}/issues/12` });
    assert.deepEqual(changes, [
      [
        "POST",
        `repos/${REPO}/issues`,
        ...["-f", "title=Add a thing", "-f", "body=The body", "-f", "labels[]=bug", "-f", "assignees[]=me"],
      ],
      ["POST", `repos/${REPO}/issues/12/dependencies/blocked_by`, "-F", "issue_id=3003"],
      ["POST", `repos/${REPO}/issues/12/dependencies/blocked_by`, "-F", "issue_id=4004"],
    ]);
  });

  test("refuses a label the repository doesn't have, creating nothing", async (t) => {
    const { tracker, changes } = await trackerWith(t);
    await assert.rejects(tracker.create({ ...NEW_ISSUE, labels: ["urgent"] }), /owner\/name has no label named urgent/);
    assert.deepEqual(changes, []);
  });

  test("refuses a blocker that isn't one of its issues, creating nothing", async (t) => {
    const { tracker, changes } = await trackerWith(t);
    await assert.rejects(
      tracker.create({ ...NEW_ISSUE, blockedBy: ["#3", "#7", "#9"] }),
      /owner\/name has no issue #7, #9/,
    );
    assert.deepEqual(changes, []);
  });

  test("refuses a scope, having one list, creating nothing", async (t) => {
    const { tracker, changes } = await trackerWith(t);
    await assert.rejects(tracker.create({ ...NEW_ISSUE, scope: "project:x" }), /owner\/name has one list/);
    assert.deepEqual(changes, []);
  });
});

describe("Linear", () => {
  const LABELS = [
    { id: "label-bug", name: "Bug", isGroup: false, parent: null },
    { id: "group-cloud", name: "cloud-agent", isGroup: true, parent: null },
    { id: "label-plan", name: "plan", isGroup: false, parent: { name: "cloud-agent" } },
  ];
  const blockerNode = {
    id: "uuid-blocker",
    identifier: "WEB-1",
    title: "Blocker",
    team: { id: "team-uuid" },
    state: { type: "unstarted", name: "Todo" },
    labels: { nodes: [] },
    inverseRelations: { nodes: [] },
    attachments: { nodes: [] },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    description: "",
  };

  // A tracker for the WEB team, whose API knows the issue WEB-1 and LABELS, recording each mutation.
  async function trackerWith(t) {
    saveLinearKeyFile("lin_api_test");
    const mutations = [];
    t.mock.method(globalThis, "fetch", async (_url, options) => {
      const { query, variables } = JSON.parse(options.body);
      let data;
      if (query.startsWith("mutation")) {
        mutations.push({ mutation: /\{ (\w+)\(/.exec(query)[1], ...variables });
        data = { issueCreate: { issue: { id: "uuid-new", identifier: "WEB-2", url: "https://linear.app/x/WEB-2" } } };
      } else if (query.includes("labels(first: $first"))
        data = { team: { labels: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: LABELS } } };
      else if (query.includes("issue(id")) data = { issue: variables.id === "WEB-1" ? blockerNode : null };
      else if (query.includes("viewer")) data = { viewer: { id: "user-me" } };
      else if (query.includes("{ team(id: $team) { id } }")) data = { team: { id: "team-uuid" } };
      else data = { team: { name: "Web", projects: { nodes: [PROJECT] } } };
      return { status: 200, ok: true, text: async () => JSON.stringify({ data }) };
    });
    const repository = createRepository(temporaryFolder(t), { name: "web-app" });
    return { tracker: await linearTracker({ root: repository, on: null }, { team: "WEB" }), mutations };
  }
  // The team's one open project, with one milestone.
  const PROJECT = {
    id: "project-uuid",
    name: "Checkout",
    url: "https://linear.app/x/project/checkout",
    priority: 0,
    icon: null,
    color: "#000000",
    status: { name: "Started", type: "started" },
    projectMilestones: { nodes: [{ id: "milestone-uuid", name: "Phase 1", sortOrder: 1 }] },
  };

  test("files the issue in a project's milestone by its scope ID", async (t) => {
    const { tracker, mutations } = await trackerWith(t);
    await tracker.create({ ...NEW_ISSUE, scope: "project:project-uuid:milestone-uuid" });
    assert.equal(mutations[0].input.projectId, "project-uuid");
    assert.equal(mutations[0].input.projectMilestoneId, "milestone-uuid");
    await tracker.create({ ...NEW_ISSUE, scope: "project:project-uuid" });
    assert.equal(mutations[1].input.projectId, "project-uuid");
    assert.equal(mutations[1].input.projectMilestoneId, undefined);
  });

  test("refuses a scope that isn't one of the team's projects or milestones, creating nothing", async (t) => {
    const { tracker, mutations } = await trackerWith(t);
    for (const scope of ["team", "project:other-uuid"])
      await assert.rejects(
        tracker.create({ ...NEW_ISSUE, scope }),
        new RegExp(`Linear team WEB has no project or milestone scope ${scope}`),
      );
    assert.deepEqual(mutations, []);
  });

  test("creates the issue in the team with its labels and the person assigned, then relates its blockers", async (t) => {
    const { tracker, mutations } = await trackerWith(t);
    const created = await tracker.create({
      ...NEW_ISSUE,
      labels: ["Bug", "cloud-agent > plan"],
      assignToMe: true,
      blockedBy: ["WEB-1"],
    });
    assert.deepEqual(created, { id: "WEB-2", url: "https://linear.app/x/WEB-2" });
    assert.deepEqual(mutations, [
      {
        mutation: "issueCreate",
        input: {
          teamId: "team-uuid",
          title: "Add a thing",
          description: "The body",
          labelIds: ["label-bug", "label-plan"],
          assigneeId: "user-me",
        },
      },
      {
        mutation: "issueRelationCreate",
        input: { issueId: "uuid-blocker", relatedIssueId: "uuid-new", type: "blocks" },
      },
    ]);
  });

  test("refuses a label the team doesn't have, creating nothing", async (t) => {
    const { tracker, mutations } = await trackerWith(t);
    await assert.rejects(tracker.create({ ...NEW_ISSUE, labels: ["plan"] }), /Linear team WEB has no label named plan/);
    assert.deepEqual(mutations, []);
  });

  test("refuses a blocker Linear can't find, creating nothing", async (t) => {
    const { tracker, mutations } = await trackerWith(t);
    await assert.rejects(
      tracker.create({ ...NEW_ISSUE, blockedBy: ["WEB-1", "WEB-404"] }),
      /Linear has no issue WEB-404/,
    );
    assert.deepEqual(mutations, []);
  });
});

describe("Beads", () => {
  // A tracker whose `bd` knows the issue notes-a1b and creates notes-n3w, recording every command that changes
  // something.
  async function trackerWith(t) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "beads-create-")));
    mkdirSync(join(root, ".beads"));
    writeFileSync(join(root, ".beads/metadata.json"), "{}");
    const changes = [];
    const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
    stubHost(t, {
      exec: async (command, args) => {
        if (command === "git") return { code: 1, stdout: "", stderr: "" };
        const [subcommand, ...rest] = args;
        if (subcommand === "version") return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
        if (subcommand === "config") return ok({ value: "" });
        if (subcommand === "list" || (subcommand === "dep" && rest[0] === "list")) return ok([]);
        if (subcommand === "show") {
          return rest[0] === "notes-a1b"
            ? ok([{ id: "notes-a1b", title: "Blocker", status: "open", priority: 2, created_at: "", updated_at: "" }])
            : { code: 1, stdout: "", stderr: "no issue found" };
        }
        changes.push(args.slice(0, -1));
        return ok(subcommand === "create" ? { id: "notes-n3w", title: NEW_ISSUE.title } : null);
      },
    });
    return { tracker: await beadsTracker({ root, on: null }), changes };
  }

  test("creates the issue, then adds its labels as given and its blockers as blocks dependencies", async (t) => {
    const { tracker, changes } = await trackerWith(t);
    const created = await tracker.create({
      ...NEW_ISSUE,
      labels: ["anything, really"],
      assignToMe: true,
      blockedBy: ["notes-a1b"],
    });
    assert.deepEqual(created, { id: "notes-n3w", url: null });
    assert.deepEqual(changes, [
      ["create", "--title=Add a thing", "--description=The body"],
      ["label", "add", "notes-n3w", "anything, really"],
      ["dep", "add", "notes-n3w", "notes-a1b"],
    ]);
  });

  test("refuses a blocker Beads can't find, creating nothing", async (t) => {
    const { tracker, changes } = await trackerWith(t);
    await assert.rejects(tracker.create({ ...NEW_ISSUE, blockedBy: ["notes-zzz"] }), /Beads has no issue notes-zzz/);
    assert.deepEqual(changes, []);
  });
});
