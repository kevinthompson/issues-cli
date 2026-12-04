import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { defaults, stubHostCountingAnnouncements } from "./support/host.js";
import { createRepository, temporaryFolder } from "./support/repository.js";
import { forgetLookups } from "../core/lookups.js";
import { settingsPath } from "../core/trackers/setting.js";
import { main } from "../cli/main.js";

const startingFolder = process.cwd();

beforeEach(() => forgetLookups());
afterEach(() => process.chdir(startingFolder));

// A repository tracked in Beads, whose stubbed `bd` creates notes-n3w and records the commands that change
// something; the change announcements are counted.
function beadsRepository(t) {
  const repository = createRepository(temporaryFolder(t));
  mkdirSync(join(repository, ".beads"));
  writeFileSync(join(repository, ".beads/metadata.json"), "{}");
  mkdirSync(join(settingsPath(), ".."), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify({ repos: { [repository]: { tracker: "beads" } } }));
  const changes = [];
  const counts = { announcements: 0 };
  const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  stubHostCountingAnnouncements(t, counts, {
    exec: async (command, args, options) => {
      if (command !== "bd") return defaults.exec(command, args, options);
      if (args[0] === "version") return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
      if (["config", "list", "show"].includes(args[0])) return ok(args[0] === "config" ? { value: "" } : []);
      changes.push(args.slice(0, -1));
      return ok(args[0] === "create" ? { id: "notes-n3w" } : null);
    },
  });
  process.chdir(repository);
  return { repository, changes, counts };
}

function pipeToStandardInput(t, text) {
  const standardInput = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", { value: Readable.from([text]), configurable: true });
  t.after(() => Object.defineProperty(process, "stdin", standardInput));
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

test("create makes the issue from a body file, prints its ID and announces the change", async (t) => {
  const { repository, changes, counts } = beadsRepository(t);
  const bodyFile = join(repository, "body.md");
  writeFileSync(bodyFile, "The body\n");
  const result = await run(t, ["create", "--title", "Add a thing", "--body-file", bodyFile, "--label", "ui"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "notes-n3w");
  assert.deepEqual(changes, [
    ["create", "--title=Add a thing", "--description=The body\n"],
    ["label", "add", "notes-n3w", "ui"],
  ]);
  assert.equal(counts.announcements, 1);
});

test("create reads the body from standard input with --body-file - and prints { id, url } with --json", async (t) => {
  const { changes } = beadsRepository(t);
  pipeToStandardInput(t, "From stdin");
  const result = await run(t, ["create", "--json", "--title", "Add a thing", "--body-file", "-"]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(JSON.parse(result.out), { id: "notes-n3w", url: null });
  assert.deepEqual(changes, [["create", "--title=Add a thing", "--description=From stdin"]]);
});

test("create exits 2 without --title or --body-file, or with an unknown option, creating nothing", async (t) => {
  const { changes, counts } = beadsRepository(t);
  for (const args of [
    ["create", "--body-file", "-"],
    ["create", "--title", "Add a thing"],
    ["create", "--title", "Add a thing", "--body-file", "-", "--priority", "1"],
    ["create", "--title"],
  ]) {
    const result = await run(t, args);
    assert.equal(result.code, 2, args.join(" "));
    assert.match(result.err, /create/);
  }
  assert.deepEqual(changes, []);
  assert.equal(counts.announcements, 0);
});

test("--help lists create and its options", async (t) => {
  const result = await run(t, ["--help"]);
  assert.match(
    result.out,
    /^ {2}create --title <title> --body-file <file> \[--label <name>\]\.\.\. \[--assign-me\] \[--blocked-by <id>\]\.\.\. \[--scope <scope>\] \[--json\]$/m,
  );
});
