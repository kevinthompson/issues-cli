import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { defaults, stubHostCountingAnnouncements } from "./support/host.js";
import { createRepository, temporaryFolder } from "./support/repository.js";
import { forgetLookups } from "../core/lookups.js";
import { settingsPath } from "../core/trackers/setting.js";
import { setIssuePriority } from "../cli/change.js";
import { main } from "../cli/main.js";

const startingFolder = process.cwd();

beforeEach(() => forgetLookups());
afterEach(() => process.chdir(startingFolder));

// A repository tracked in Beads holding one issue at P2 (medium), whose stubbed `bd` applies each priority update
// to the issue, so a later `show` reads it; the updates and change announcements are counted.
function beadsRepository(t) {
  const repository = createRepository(temporaryFolder(t));
  mkdirSync(join(repository, ".beads"));
  writeFileSync(join(repository, ".beads/metadata.json"), "{}");
  mkdirSync(join(settingsPath(), ".."), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify({ repos: { [repository]: { tracker: "beads" } } }));
  const record = {
    id: "notes-a1b",
    title: "Something",
    status: "open",
    priority: 2,
    created_at: "2026-01-01T00:00:00Z",
    dependencies: [],
    description: "",
    labels: [],
  };
  const updates = [];
  const counts = { announcements: 0 };
  const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  stubHostCountingAnnouncements(t, counts, {
    exec: async (command, args, options) => {
      if (command !== "bd") return defaults.exec(command, args, options);
      if (args[0] === "version") return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
      if (args[0] === "show")
        return args[1] === record.id ? ok([record]) : { code: 1, stdout: "", stderr: "no issue found" };
      if (args[0] === "update") {
        updates.push(args.slice(1).filter((arg) => arg !== "--json"));
        record.priority = Number(args[args.indexOf("--priority") + 1]);
      }
      return ok(null);
    },
  });
  process.chdir(repository);
  return { record, updates, counts };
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

test("priority saves the priority, announces the change, and show prints it", async (t) => {
  const { record, updates, counts } = beadsRepository(t);
  assert.match((await run(t, ["show", record.id])).out, /^Priority: Medium$/m);
  const result = await run(t, ["priority", record.id, "urgent"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "Set notes-a1b's priority to urgent");
  assert.deepEqual(updates, [[record.id, "--priority", "0"]]);
  assert.equal(counts.announcements, 1);
  assert.match((await run(t, ["show", record.id])).out, /^Priority: Urgent$/m);
});

test("priority exits 2 for a priority that isn't one of the five, changing nothing", async (t) => {
  const { record, updates, counts } = beadsRepository(t);
  const result = await run(t, ["priority", record.id, "critical"]);
  assert.equal(result.code, 2);
  assert.match(result.err, /critical isn't one of none, urgent, high, medium, low/);
  assert.deepEqual(updates, []);
  assert.equal(counts.announcements, 0);
});

test("priority exits 1 for an unknown issue, changing nothing", async (t) => {
  const { updates } = beadsRepository(t);
  const result = await run(t, ["priority", "notes-zzz", "high"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /notes-zzz: not found/);
  assert.deepEqual(updates, []);
});

test("setting a priority refuses a tracker whose issues have no priority", async () => {
  const tracker = {
    name: "GitHub",
    writable: true,
    prioritized: false,
    get: async () => assert.fail("read the issue"),
    update: async () => assert.fail("saved a priority"),
  };
  await assert.rejects(setIssuePriority(tracker, "#1", 2), /GitHub issues have no priority/);
});

test("--help lists priority", async (t) => {
  const result = await run(t, ["--help"]);
  assert.match(result.out, /^ {2}priority <id> <priority> /m);
});
