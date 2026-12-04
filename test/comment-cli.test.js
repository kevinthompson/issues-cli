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

// A repository tracked in Beads holding the issue notes-a1b, whose stubbed `bd` records each comment added; the
// change announcements are counted.
function beadsRepository(t) {
  const repository = createRepository(temporaryFolder(t));
  mkdirSync(join(repository, ".beads"));
  writeFileSync(join(repository, ".beads/metadata.json"), "{}");
  mkdirSync(join(settingsPath(), ".."), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify({ repos: { [repository]: { tracker: "beads" } } }));
  const record = { id: "notes-a1b", title: "Something", status: "open", priority: 2, dependencies: [] };
  const comments = [];
  const counts = { announcements: 0 };
  const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  stubHostCountingAnnouncements(t, counts, {
    exec: async (command, args, options) => {
      if (command !== "bd") return defaults.exec(command, args, options);
      if (args[0] === "version") return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
      if (args[0] === "show")
        return args[1] === record.id ? ok([record]) : { code: 1, stdout: "", stderr: "no issue found" };
      if (args[0] === "comments") comments.push({ id: args[2], body: args.at(-1) });
      return ok(args[0] === "config" ? { value: "" } : []);
    },
  });
  process.chdir(repository);
  return {
    comments,
    counts,
    bodyFile: (text) => {
      const path = join(temporaryFolder(t), "comment.md");
      writeFileSync(path, text);
      return path;
    },
  };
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

test("comment posts the body file on the issue and announces the change", async (t) => {
  const { comments, counts, bodyFile } = beadsRepository(t);
  const result = await run(t, ["comment", "notes-a1b", "--body-file", bodyFile("A finding\n")]);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "Commented on notes-a1b");
  assert.deepEqual(comments, [{ id: "notes-a1b", body: "A finding\n" }]);
  assert.equal(counts.announcements, 1);
});

test("comment reads the body from standard input with --body-file -", async (t) => {
  const { comments } = beadsRepository(t);
  pipeToStandardInput(t, "From stdin");
  const result = await run(t, ["comment", "notes-a1b", "--body-file", "-"]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(comments, [{ id: "notes-a1b", body: "From stdin" }]);
});

test("comment exits 1 for an empty body or an unknown issue, posting nothing", async (t) => {
  const { comments, counts, bodyFile } = beadsRepository(t);
  const empty = await run(t, ["comment", "notes-a1b", "--body-file", bodyFile(" \n")]);
  assert.equal(empty.code, 1);
  assert.match(empty.err, /is empty/);
  const unknown = await run(t, ["comment", "notes-zzz", "--body-file", bodyFile("A finding")]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /notes-zzz: not found/);
  assert.deepEqual(comments, []);
  assert.equal(counts.announcements, 0);
});

test("comment exits 2 without an issue ID or --body-file, or with an unknown option, posting nothing", async (t) => {
  const { comments } = beadsRepository(t);
  for (const args of [
    ["comment", "notes-a1b"],
    ["comment", "--body-file", "-"],
    ["comment", "notes-a1b", "--body-file"],
    ["comment", "notes-a1b", "--body-file", "-", "--title", "x"],
  ]) {
    const result = await run(t, args);
    assert.equal(result.code, 2, args.join(" "));
    assert.match(result.err, /comment/);
  }
  assert.deepEqual(comments, []);
});

test("--help lists comment", async (t) => {
  const result = await run(t, ["--help"]);
  assert.match(result.out, /^ {2}comment <id> --body-file <file>$/m);
});
