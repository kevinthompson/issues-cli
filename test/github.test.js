import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { stubHost } from "./support/host.js";
import { githubTracker } from "../core/trackers/github.js";

const REPO = "owner/name";
const VIEWER = "me";

const issueNode = (
  number,
  {
    state = "OPEN",
    stateReason = null,
    labels = [],
    assignees = [],
    pullRequests = [],
    comments = [],
    author = null,
  } = {},
) => ({
  comments: { nodes: comments },
  author,
  number,
  title: `Issue ${number}`,
  url: `https://github.com/${REPO}/issues/${number}`,
  body: "",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  closedAt: null,
  state,
  stateReason,
  milestone: null,
  labels: { nodes: labels.map((name) => ({ name, color: "ededed" })) },
  assignees: { nodes: assignees.map((login) => ({ login, name: login, avatarUrl: null })) },
  blockedBy: { nodes: [] },
  closedByPullRequestsReferences: {
    nodes: pullRequests.map((pullRequest) => {
      const { state, checkState = null } = typeof pullRequest === "string" ? { state: pullRequest } : pullRequest;
      return {
        number: 100,
        title: "Fix",
        url: `https://github.com/${REPO}/pull/100`,
        state,
        isDraft: false,
        headRefName: `${number}-fix`,
        repository: { nameWithOwner: REPO },
        commits: { nodes: [{ commit: { statusCheckRollup: checkState && { state: checkState } } }] },
      };
    }),
  },
});

const REPOSITORY_LABELS = ["bug", "enhancement", "needs review"];

// A tracker whose `gh` answers every issue query with `nodes`, leaving out their comments when the query doesn't
// select them, and lists REPOSITORY_LABELS, recording each REST request and `gh issue edit` it makes.
async function trackerWith(t, nodes) {
  const restRequests = [],
    issueEdits = [];
  const ok = (stdout) => ({ code: 0, stdout, stderr: "" });
  stubHost(t, {
    exec: async (command, args) => {
      if (command === "git") return { code: 1, stdout: "", stderr: "" };
      if (args[1] === "graphql") {
        const number = args.find((arg) => arg.startsWith("number="))?.split("=")[1];
        const selectsComments = args.find((arg) => arg.startsWith("query=")).includes("comments(");
        const answered = nodes.map(({ comments, ...node }) => (selectsComments ? { ...node, comments } : node));
        const matching = number ? answered.find((node) => node.number === Number(number)) : null;
        return ok(
          JSON.stringify({
            data: {
              repository: number
                ? { issue: matching }
                : { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: answered } },
            },
          }),
        );
      }
      if (args[1] === "user") return ok(`${VIEWER}\n`);
      if (args[0] === "label") return ok(JSON.stringify(REPOSITORY_LABELS.map((name) => ({ name }))));
      if (args[0] === "issue") {
        issueEdits.push(args.slice(1));
        return ok("");
      }
      restRequests.push(args.slice(2, 4).join(" "));
      return ok("{}");
    },
  });
  const tracker = await githubTracker({ root: "/repository", on: null }, { repo: REPO });
  return { tracker, restRequests, issueEdits };
}

const statusesOf = (issues) => Object.fromEntries(issues.map((issue) => [issue.id, issue.status]));

describe("GitHub tracker statuses", () => {
  test("derive each status from state, linked pull requests and assignees, never from labels", async (t) => {
    const { tracker } = await trackerWith(t, [
      issueNode(1),
      issueNode(2, { labels: ["todo"] }),
      issueNode(3, { labels: ["bug"] }),
      issueNode(4, { assignees: ["someone"] }),
      issueNode(5, { pullRequests: ["OPEN"] }),
      issueNode(6, { pullRequests: ["CLOSED"] }),
      issueNode(7, { state: "CLOSED", stateReason: "COMPLETED" }),
      issueNode(8, { state: "CLOSED", stateReason: "NOT_PLANNED" }),
    ]);
    assert.deepEqual(statusesOf(await tracker.list()), {
      "#1": "todo",
      "#2": "todo",
      "#3": "todo",
      "#4": "in-progress",
      "#5": "in-review",
      "#6": "todo",
      "#7": "done",
      "#8": "canceled",
    });
  });

  test("list a todo label like any other label", async (t) => {
    const { tracker } = await trackerWith(t, [issueNode(1, { labels: ["todo", "bug"] })]);
    const [issue] = await tracker.list();
    assert.deepEqual(issue.labels, ["todo", "bug"]);
    assert.deepEqual(Object.keys(issue.labelColors), ["todo", "bug"]);
  });

  test("offer no backlog status", async (t) => {
    const { tracker } = await trackerWith(t, []);
    assert.deepEqual(tracker.statuses, ["todo", "in-progress", "done", "canceled"]);
  });

  test("set an issue to todo by unassigning the person, without touching labels", async (t) => {
    const { tracker, restRequests } = await trackerWith(t, [issueNode(1, { assignees: [VIEWER] })]);
    const [issue] = await tracker.list();
    await tracker.update(issue, { status: "todo" });
    assert.deepEqual(restRequests, [`DELETE repos/${REPO}/issues/1/assignees`]);
  });

  test("set an issue to in progress by assigning the person, without touching labels", async (t) => {
    const { tracker, restRequests } = await trackerWith(t, [issueNode(1)]);
    const [issue] = await tracker.list();
    await tracker.update(issue, { status: "in-progress" });
    assert.deepEqual(restRequests, [`POST repos/${REPO}/issues/1/assignees`]);
  });
});

describe("GitHub tracker search", () => {
  test("reads the open issues with their bodies and finds those holding the words", async (t) => {
    const queries = [];
    stubHost(t, {
      exec: async (command, args) => {
        if (command === "git") return { code: 1, stdout: "", stderr: "" };
        queries.push(args.find((arg) => arg.startsWith("query=")));
        const nodes = [
          { ...issueNode(1), body: "Search the repository" },
          { ...issueNode(2), body: "Unrelated" },
        ];
        const data = { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
        return { code: 0, stdout: JSON.stringify({ data }), stderr: "" };
      },
    });
    const tracker = await githubTracker({ root: "/repository", on: null }, { repo: REPO });
    const found = await tracker.search(["search"]);
    assert.deepEqual(
      found.map((issue) => [issue.id, issue.body]),
      [["#1", "Search the repository"]],
    );
    assert.equal(queries.length, 1);
    assert.match(queries[0], /states: \[OPEN\]/);
    assert.match(queries[0], /\bbody\b/);
  });
});

describe("GitHub tracker pull request checks", () => {
  test("report failing checks from the last commit's check rollup, or null without checks", async (t) => {
    const { tracker } = await trackerWith(t, [
      issueNode(1, { pullRequests: [{ state: "OPEN", checkState: "FAILURE" }] }),
      issueNode(2, { pullRequests: [{ state: "OPEN", checkState: "ERROR" }] }),
      issueNode(3, { pullRequests: [{ state: "OPEN", checkState: "PENDING" }] }),
      issueNode(4, { pullRequests: [{ state: "OPEN", checkState: "SUCCESS" }] }),
      issueNode(5, { pullRequests: ["OPEN"] }),
    ]);
    const checksOf = (issues) =>
      Object.fromEntries(issues.map((issue) => [issue.id, issue.pullRequests[0].checksFailing]));
    assert.deepEqual(checksOf(await tracker.list()), { "#1": true, "#2": true, "#3": false, "#4": false, "#5": null });
  });
});

describe("GitHub tracker labels", () => {
  test("adds and removes labels by name with one gh issue edit", async (t) => {
    const { tracker, issueEdits, restRequests } = await trackerWith(t, [issueNode(1, { labels: ["bug"] })]);
    const [issue] = await tracker.list();
    await tracker.update(issue, { addLabels: ["enhancement", "needs review"], removeLabels: ["bug"] });
    assert.deepEqual(issueEdits, [
      [
        "edit",
        "1",
        "--repo",
        REPO,
        "--add-label",
        "enhancement",
        "--add-label",
        "needs review",
        "--remove-label",
        "bug",
      ],
    ]);
    assert.deepEqual(restRequests, []);
  });

  test("refuses a label the repository doesn't have, naming it and changing nothing", async (t) => {
    const { tracker, issueEdits } = await trackerWith(t, [issueNode(1)]);
    const [issue] = await tracker.list();
    await assert.rejects(
      tracker.update(issue, { addLabels: ["bug", "wontfix"] }),
      /owner\/name has no label named wontfix/,
    );
    await assert.rejects(tracker.update(issue, { removeLabels: ["gone"] }), /has no label named gone/);
    assert.deepEqual(issueEdits, []);
  });

  test("lists the repository's labels", async (t) => {
    const { tracker } = await trackerWith(t, []);
    assert.deepEqual(await tracker.labels(), REPOSITORY_LABELS);
  });
});

describe("GitHub tracker comments", () => {
  const comment = (login, createdAt, body) => ({
    author: login && { login, avatarUrl: `https://avatars.example/${login}` },
    createdAt,
    body,
  });

  test("get loads an issue's comments with its body, in GitHub's oldest-first order", async (t) => {
    const { tracker } = await trackerWith(t, [
      issueNode(1, {
        comments: [
          comment("someone", "2026-01-02T00:00:00Z", "First\n"),
          comment(null, "2026-01-03T00:00:00Z", "From a deleted account"),
        ],
      }),
    ]);
    assert.deepEqual((await tracker.get("#1")).comments, [
      {
        author: "someone",
        avatar: "https://avatars.example/someone",
        created: "2026-01-02T00:00:00Z",
        body: "First",
      },
      { author: "ghost", avatar: null, created: "2026-01-03T00:00:00Z", body: "From a deleted account" },
    ]);
  });

  test("get gives an issue without comments an empty list", async (t) => {
    const { tracker } = await trackerWith(t, [issueNode(1)]);
    assert.deepEqual((await tracker.get("#1")).comments, []);
  });

  test("list leaves comments unloaded", async (t) => {
    const { tracker } = await trackerWith(t, [
      issueNode(1, { comments: [comment("someone", "2026-01-02T00:00:00Z", "First")] }),
    ]);
    assert.equal((await tracker.list())[0].comments, null);
  });
});

describe("GitHub tracker creator", () => {
  test("names the issue's author, with their avatar", async (t) => {
    const { tracker } = await trackerWith(t, [
      issueNode(1, { author: { login: "ada", name: "Ada Lovelace", avatarUrl: "https://avatars.example/ada" } }),
      issueNode(2, { author: { login: "octobot", avatarUrl: "https://avatars.example/octobot" } }),
    ]);
    const [named, unnamed] = await tracker.list();
    assert.equal(named.creator, "Ada Lovelace");
    assert.equal(named.creatorAvatar, "https://avatars.example/ada");
    assert.equal(unnamed.creator, "octobot");
  });

  test("has no creator for an issue whose author's account was deleted", async (t) => {
    const { tracker } = await trackerWith(t, [issueNode(1)]);
    const [issue] = await tracker.list();
    assert.equal(issue.creator, null);
    assert.equal(issue.creatorAvatar, null);
  });
});

describe("GitHub tracker blockers", () => {
  // REST IDs of the repository's issues by number; #9 is a pull request. #5 is blocked by #3.
  const REST_IDS = { 3: "3003", 4: "4004", 5: "5005" };

  // A tracker whose `gh` reads #5, blocking the open #6 and the closed #7, recording each dependency change.
  async function trackerWith(t) {
    const changes = [];
    const ok = (stdout) => ({ code: 0, stdout, stderr: "" });
    const related = (number, state = "OPEN") => ({ number, state, repository: { nameWithOwner: REPO } });
    stubHost(t, {
      exec: async (command, args) => {
        if (command === "git") return { code: 1, stdout: "", stderr: "" };
        if (args[1] === "graphql") {
          const node = { ...issueNode(5), blocking: { nodes: [related(6), related(7, "CLOSED")] } };
          return ok(JSON.stringify({ data: { repository: { issue: node } } }));
        }
        if (args[1] === "-X") {
          changes.push(args.slice(2));
          return ok("");
        }
        if (args[1].includes("/dependencies/blocked_by")) return ok(`${REST_IDS[3]}\n`);
        const number = /issues\/(\d+)$/.exec(args[1])?.[1];
        if (number === "9") return ok("");
        return REST_IDS[number] ? ok(`${REST_IDS[number]}\n`) : { code: 1, stdout: "", stderr: "Not Found (HTTP 404)" };
      },
    });
    const tracker = await githubTracker({ root: "/repository", on: null }, { repo: REPO });
    return { tracker, changes, issue: await tracker.get("#5") };
  }

  const blockedBy = `repos/${REPO}/issues/5/dependencies/blocked_by`;

  test("get reads the open issues an issue blocks", async (t) => {
    const { issue } = await trackerWith(t);
    assert.deepEqual(issue.blocks, ["#6"]);
  });

  test("adds and removes issue dependencies by REST ID", async (t) => {
    const { tracker, changes, issue } = await trackerWith(t);
    await tracker.update(issue, { addBlockers: ["#4"], removeBlockers: ["3"] });
    assert.deepEqual(changes, [
      ["POST", blockedBy, "-F", "issue_id=4004"],
      ["DELETE", `${blockedBy}/3003`],
    ]);
  });

  test("refuses an issue it can't find or one that doesn't block it, changing nothing", async (t) => {
    const { tracker, changes, issue } = await trackerWith(t);
    await assert.rejects(
      tracker.update(issue, { addBlockers: ["#4", "#9"], removeBlockers: ["#3"] }),
      /owner\/name has no issue #9/,
    );
    await assert.rejects(
      tracker.update(issue, { addBlockers: ["#3"], removeBlockers: ["#4"] }),
      /#5 isn't blocked by #4/,
    );
    assert.deepEqual(changes, []);
  });
});
