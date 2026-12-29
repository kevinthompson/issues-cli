import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { defaults, stubHostCountingAnnouncements } from "./support/host.js";
import { saveLinearKeyFile } from "./support/linear-key.js";
import { createClonedRepository, git, temporaryFolder } from "./support/repository.js";
import { writeSettings } from "./support/settings.js";
import { forgetLookups } from "../core/lookups.js";
import { trackerFor } from "../core/trackers/index.js";
import { main } from "../cli/main.js";

const startingFolder = process.cwd();
const startingPath = process.env.PATH;
const gitPath = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

beforeEach(() => forgetLookups());
afterEach(() => {
  process.chdir(startingFolder);
  process.env.PATH = startingPath;
});

const CREATED = "2026-01-01T00:00:00Z";
const none = { nodes: [] };
const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const slug = (title) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Each tracker's service, holding one issue in progress as `stored`, { title, body }: `exec` answers its CLI and
// `linear` Linear's API, both saving what they're sent to `stored` and adding each save to `saves`.
const SERVICES = {
  beads: {
    id: "notes-a1b",
    oldBranch: "notes-a1b-old-title",
    newBranch: "notes-a1b-new-title",
    setting: { tracker: "beads" },
    exec: (stored, saves) => (command, args) => {
      if (command !== "bd") return null;
      if (args[0] === "update") {
        const valueOf = (flag) => args.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1);
        const saved = { title: valueOf("--title"), body: valueOf("--description") };
        saves.push(saved);
        Object.assign(stored, JSON.parse(JSON.stringify(saved)));
      }
      if (args[0] !== "show") return ok(null);
      if (args[1] !== "notes-a1b") return { code: 1, stdout: "", stderr: "no issue found" };
      const { title, body } = stored;
      return ok([
        { id: "notes-a1b", title, description: body, status: "in_progress", priority: 2, created_at: CREATED },
      ]);
    },
  },
  github: {
    id: "#7",
    oldBranch: "7-old-title",
    newBranch: "7-new-title",
    setting: { tracker: "github", repo: "owner/name" },
    exec: (stored, saves) => (command, args) => {
      if (command !== "gh") return null;
      if (args.includes("PATCH")) {
        const valueOf = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
        const saved = { title: valueOf("title"), body: valueOf("body") };
        saves.push(saved);
        Object.assign(stored, JSON.parse(JSON.stringify(saved)));
        return ok({});
      }
      const issue = args.includes("number=7") && {
        number: 7,
        ...stored,
        state: "OPEN",
        createdAt: CREATED,
        labels: none,
        assignees: { nodes: [{ login: "me" }] },
        blockedBy: none,
        closedByPullRequestsReferences: none,
      };
      return ok({ data: { repository: { issue: issue || null } } });
    },
  },
  linear: {
    id: "WEB-7",
    oldBranch: "ada/web-7-old-title",
    newBranch: "ada/web-7-new-title",
    setting: { tracker: "linear", team: "WEB" },
    exec: () => () => null,
    linear:
      (stored, saves) =>
      ({ query, variables }) => {
        if (query.includes("issueUpdate")) {
          const saved = { title: variables.input.title, body: variables.input.description };
          saves.push(saved);
          Object.assign(stored, JSON.parse(JSON.stringify(saved)));
          return {};
        }
        if (!query.includes("issue(id")) return { team: { name: "Web", projects: none } };
        if (variables.id !== "WEB-7") return { issue: null };
        const { title, body } = stored;
        const issue = {
          id: "uuid-7",
          identifier: "WEB-7",
          title,
          description: body,
          branchName: `ada/web-7-${slug(title)}`,
          team: { id: "team-1" },
          state: { type: "started", name: "In Progress" },
          labels: none,
          inverseRelations: none,
          attachments: none,
          createdAt: CREATED,
        };
        return { issue };
      },
  },
};

// A clone, which the test runs in, whose issue is titled "Old title" in `service`.
function repositoryWith(t, service) {
  const folder = temporaryFolder(t);
  const { clone: repository } = createClonedRepository(folder);
  mkdirSync(join(repository, ".beads"));
  writeFileSync(join(repository, ".beads/metadata.json"), "{}");
  writeSettings({ repos: { [repository]: service.setting } });
  const stored = { title: "Old title", body: "Old body" },
    saves = [],
    counts = { announcements: 0 };
  const answer = service.exec(stored, saves);
  stubHostCountingAnnouncements(t, counts, {
    exec: async (command, args, options) => answer(command, args) ?? defaults.exec(command, args, options),
  });
  if (service.linear) {
    saveLinearKeyFile("lin_api_test");
    const answerLinear = service.linear(stored, saves);
    t.mock.method(globalThis, "fetch", async (_url, options) => {
      const data = answerLinear(JSON.parse(options.body));
      return { status: 200, ok: true, text: async () => JSON.stringify({ data }) };
    });
  }
  process.chdir(repository);
  return { folder, repository, stored, saves, counts };
}

async function run(t, args) {
  const out = [],
    err = [];
  const log = t.mock.method(console, "log", (line) => out.push(line));
  const error = t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(args);
  log.mock.restore();
  error.mock.restore();
  return { code, out: out.join("\n"), err: err.join("\n") };
}

// Leaves only git and a Claude Code with no sessions on the PATH, so listing cleanups never asks the person's own.
function hideInstalledPrograms(folder) {
  const bin = join(folder, "bin");
  mkdirSync(bin);
  for (const [name, body] of [
    ["git", `exec '${gitPath}' "$@"`],
    ["claude", "echo '[]'"],
  ]) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  process.env.PATH = bin;
}

for (const [kind, service] of Object.entries(SERVICES)) {
  const { id, oldBranch, newBranch } = service;
  describe(`title in ${kind}`, () => {
    test("saves the title exactly as given and announces the change", async (t) => {
      const { saves, counts } = repositoryWith(t, service);
      const title = `--title=@x "quoted" 'single' $(echo no) \`id\` \\n; a=b`;
      const result = await run(t, ["title", id, title]);
      assert.equal(result.code, 0, result.err);
      assert.equal(result.out, `Set ${id}'s title to ${title}`);
      assert.deepEqual(saves, [{ title, body: undefined }]);
      assert.equal(counts.announcements, 1);
    });

    test("saves neither title nor body when either changed since the issue was read", async (t) => {
      const { repository, stored, saves } = repositoryWith(t, service);
      const tracker = await trackerFor({ root: repository, on: null });
      const issue = await tracker.get(id);
      const both = { title: "New title", body: "New body" };

      stored.title = "Someone else's title";
      await assert.rejects(tracker.update(issue, { title: "New title" }), /changed .* while you were editing it/);
      await assert.rejects(tracker.update(issue, both), /changed .* while you were editing it/);
      stored.title = "Old title";
      stored.body = "Someone else's body";
      await assert.rejects(tracker.update(issue, both), /changed .* while you were editing it/);
      assert.deepEqual(saves, []);

      stored.body = "Old body";
      await tracker.update(issue, both);
      assert.deepEqual(saves, [both]);
    });

    test("leaves the issue on the branch and worktree it already has", async (t) => {
      const { folder, repository } = repositoryWith(t, service);
      const worktree = join(folder, "worktree");
      git(repository, "worktree", "add", "-q", "-b", oldBranch, worktree);
      for (const title of ["New title", "Newer title"]) assert.equal((await run(t, ["title", id, title])).code, 0);

      assert.equal((await run(t, ["branch", id])).out, oldBranch);
      const opened = JSON.parse((await run(t, ["worktree", id, "--json"])).out);
      assert.deepEqual(opened, { path: worktree, created: false });
      hideInstalledPrograms(folder);
      const [cleanup] = JSON.parse((await run(t, ["cleanup", "--list", "--json"])).out);
      assert.deepEqual([cleanup.issue.id, cleanup.path, cleanup.branch], [id, worktree, oldBranch]);
    });

    test("leaves the issue on a branch only origin has", async (t) => {
      const { repository } = repositoryWith(t, service);
      git(repository, "push", "-q", "origin", `main:${oldBranch}`);
      assert.equal((await run(t, ["title", id, "New title"])).code, 0);
      assert.equal((await run(t, ["branch", id])).out, oldBranch);
    });

    test("names the branch after the new title when no work has started", async (t) => {
      repositoryWith(t, service);
      await run(t, ["title", id, "New title"]);
      assert.equal((await run(t, ["branch", id])).out, newBranch);
    });

    test("refuses a blank title, a line break and an unknown issue, changing nothing", async (t) => {
      const { saves, counts } = repositoryWith(t, service);
      const refusals = [
        [id, "", /title is empty/],
        [id, " \t", /title is empty/],
        [id, "One\nTwo", /title has a line break/],
        [id, "One\rTwo", /title has a line break/],
        [kind === "github" ? "#404" : "WEB-404", "New title", /404: not found/],
      ];
      for (const [issueId, title, reason] of refusals) {
        const result = await run(t, ["title", issueId, title]);
        assert.equal(result.code, 1);
        assert.match(result.err, reason);
      }
      assert.deepEqual(saves, []);
      assert.equal(counts.announcements, 0);
    });
  });
}
