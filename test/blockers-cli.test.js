import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { defaults, stubHostCountingAnnouncements } from "./support/host.js";
import { createRepository, temporaryFolder } from "./support/repository.js";
import { forgetLookups } from "../core/lookups.js";
import { settingsPath } from "../core/trackers/setting.js";
import { main } from "../cli/main.js";

const startingFolder = process.cwd();

beforeEach(() => forgetLookups());
afterEach(() => process.chdir(startingFolder));

// A repository tracked in Beads holding notes-a1b, notes-b2c and notes-c3d, whose stubbed `bd` applies each
// dependency change, so a later `show` reads it; the change announcements are counted.
function beadsRepository(t) {
  const repository = createRepository(temporaryFolder(t));
  mkdirSync(join(repository, ".beads"));
  writeFileSync(join(repository, ".beads/metadata.json"), "{}");
  mkdirSync(join(settingsPath(), ".."), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify({ repos: { [repository]: { tracker: "beads" } } }));
  const record = (id) => ({ id, title: id, status: "open", priority: 2, created_at: "", description: "" });
  const records = ["notes-a1b", "notes-b2c", "notes-c3d"].map(record);
  const blockedBy = new Map(records.map(({ id }) => [id, []]));
  const asDependency = (id) => ({ ...records.find((each) => each.id === id), dependency_type: "blocks" });
  const changes = [];
  const counts = { announcements: 0 };
  const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  stubHostCountingAnnouncements(t, counts, {
    exec: async (command, args, options) => {
      if (command !== "bd") return defaults.exec(command, args, options);
      const [subcommand, action, id, other] = args;
      if (subcommand === "version") return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
      if (subcommand === "show") {
        const found = records.find((each) => each.id === action);
        if (!found) return { code: 1, stdout: "", stderr: "no issue found" };
        return ok([{ ...found, dependencies: blockedBy.get(found.id).map(asDependency) }]);
      }
      if (subcommand === "dep" && action === "list") {
        if (other === "--direction=down") return ok(blockedBy.get(id).map(asDependency));
        return ok([...blockedBy].filter(([, blockers]) => blockers.includes(id)).map(([each]) => asDependency(each)));
      }
      if (subcommand === "dep") {
        changes.push([action, id, other]);
        const blockers = blockedBy.get(id);
        blockedBy.set(id, action === "add" ? [...blockers, other] : blockers.filter((each) => each !== other));
      }
      return ok(null);
    },
  });
  process.chdir(repository);
  return { changes, counts };
}

async function run(t, args) {
  const out = [],
    err = [];
  t.mock.method(console, "log", (line) => out.push(line));
  t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(args);
  t.mock.restoreAll();
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("blockers adds and removes blockers, which show then lists both ways, and announces each change", async (t) => {
  const { changes, counts } = beadsRepository(t);
  const added = await run(t, ["blockers", "notes-a1b", "--add", "notes-b2c", "--add", "notes-c3d"]);
  assert.equal(added.code, 0, added.err);
  assert.equal(added.out, "notes-a1b: added blocker notes-b2c, added blocker notes-c3d");
  assert.match((await run(t, ["show", "notes-a1b"])).out, /^Blocked by: notes-b2c, notes-c3d$/m);
  assert.deepEqual(JSON.parse((await run(t, ["show", "notes-b2c", "--json"])).out).blocks, ["notes-a1b"]);
  assert.match((await run(t, ["show", "notes-b2c"])).out, /^Blocks: notes-a1b$/m);

  const removed = await run(t, ["blockers", "notes-a1b", "--remove", "notes-b2c"]);
  assert.equal(removed.code, 0, removed.err);
  assert.equal(removed.out, "notes-a1b: removed blocker notes-b2c");
  assert.match((await run(t, ["show", "notes-a1b"])).out, /^Blocked by: notes-c3d$/m);
  assert.deepEqual(changes, [
    ["add", "notes-a1b", "notes-b2c"],
    ["add", "notes-a1b", "notes-c3d"],
    ["remove", "notes-a1b", "notes-b2c"],
  ]);
  assert.equal(counts.announcements, 2);
});

test("blockers exits 1 for an issue the tracker can't find, changing nothing", async (t) => {
  const { changes, counts } = beadsRepository(t);
  const result = await run(t, ["blockers", "notes-a1b", "--add", "notes-b2c", "--add", "notes-zzz"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /Beads has no issue notes-zzz/);
  assert.deepEqual(changes, []);
  assert.equal(counts.announcements, 0);
});

test("blockers exits 2 without an issue to add or remove", async (t) => {
  beadsRepository(t);
  const result = await run(t, ["blockers", "notes-a1b"]);
  assert.equal(result.code, 2);
  assert.match(result.err, /at least one --add <id> or --remove <id>/);
});
