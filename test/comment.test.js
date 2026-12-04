import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { stubHost } from "./support/host.js";
import { saveLinearKeyFile } from "./support/linear-key.js";
import { createRepository, temporaryFolder } from "./support/repository.js";
import { forgetLookups } from "../core/lookups.js";
import { beadsTracker } from "../core/trackers/beads.js";
import { githubTracker } from "../core/trackers/github.js";
import { linearTracker } from "../core/trackers/linear.js";

const BODY = "- [ ] A note\n\nWith `code`.";

beforeEach(() => forgetLookups());

test("GitHub posts the comment to the issue's comments, as gh api's raw body field", async (t) => {
  const requests = [];
  stubHost(t, {
    exec: async (command, args) => {
      if (command === "git") return { code: 1, stdout: "", stderr: "" };
      requests.push(args);
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  const tracker = await githubTracker({ root: "/repository", on: null }, { repo: "owner/name" });
  await tracker.comment({ id: "#3", number: 3 }, BODY);
  assert.deepEqual(requests, [["api", "-X", "POST", "repos/owner/name/issues/3/comments", "-f", `body=${BODY}`]]);
});

test("Linear creates the comment on the issue", async (t) => {
  saveLinearKeyFile("lin_api_test");
  const mutations = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { query, variables } = JSON.parse(options.body);
    let data;
    if (query.startsWith("mutation")) {
      mutations.push({ mutation: /\{ (\w+)\(/.exec(query)[1], ...variables });
      data = { commentCreate: { success: true } };
    } else data = { team: { name: "Web", projects: { nodes: [] } } };
    return { status: 200, ok: true, text: async () => JSON.stringify({ data }) };
  });
  const repository = createRepository(temporaryFolder(t), { name: "web-app" });
  const tracker = await linearTracker({ root: repository, on: null }, { team: "WEB" });
  await tracker.comment({ id: "WEB-1", linearId: "uuid-1" }, BODY);
  assert.deepEqual(mutations, [{ mutation: "commentCreate", input: { issueId: "uuid-1", body: BODY } }]);
});

test("Beads adds the comment with bd comments add, passing a body that starts with a dash as text", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "beads-comment-")));
  mkdirSync(join(root, ".beads"));
  writeFileSync(join(root, ".beads/metadata.json"), "{}");
  const changes = [];
  const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  stubHost(t, {
    exec: async (command, args) => {
      if (command === "git") return { code: 1, stdout: "", stderr: "" };
      if (args[0] === "version") return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
      if (args[0] === "config") return ok({ value: "" });
      if (args[0] === "list") return ok([]);
      changes.push(args);
      return ok({});
    },
  });
  const tracker = await beadsTracker({ root, on: null });
  await tracker.comment({ id: "notes-a1b" }, BODY);
  assert.deepEqual(changes, [["comments", "add", "notes-a1b", "--json", "--", BODY]]);
});
