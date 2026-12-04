import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { defaults, stubHerdr } from "./support/herdr.js";
import { createRepository, git, temporaryFolder } from "./support/repository.js";
import { forgetLookups } from "../core/lookups.js";
import { main } from "../cli/main.js";

beforeEach(() => forgetLookups());

// Stubs `bd`, which runs unless `installed` is false; other programs, such as git, run. Records each folder
// `bd` runs in.
function stubBd(t, { installed = true } = {}) {
  const folders = [];
  stubHerdr(t, {
    exec: async (command, args, options) => {
      if (command !== "bd") return defaults.exec(command, args, options);
      if (!installed) throw Object.assign(new Error("spawn bd ENOENT"), { code: "ENOENT" });
      folders.push(options.cwd);
      return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
    },
  });
  return folders;
}

function initializeBeads(repository) {
  mkdirSync(join(repository, ".beads"));
  writeFileSync(join(repository, ".beads/metadata.json"), "{}");
}

function runIn(t, folder) {
  const previous = process.cwd();
  process.chdir(folder);
  t.after(() => process.chdir(previous));
}

async function auth(t) {
  const out = [];
  const err = [];
  t.mock.method(console, "log", (line) => out.push(line));
  t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(["auth", "beads"]);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("auth beads exits 0 when bd runs and the main checkout has a Beads database", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  initializeBeads(repository);
  stubBd(t);
  runIn(t, repository);
  const { code, err } = await auth(t);
  assert.equal(code, 0);
  assert.equal(err, "");
});

test("auth beads checks the main checkout's database from a linked worktree", async (t) => {
  const folder = temporaryFolder(t);
  const repository = createRepository(folder);
  initializeBeads(repository);
  const worktree = join(folder, "worktree");
  git(repository, "worktree", "add", "-q", "-b", "feature", worktree);
  const folders = stubBd(t);
  runIn(t, worktree);
  const { code } = await auth(t);
  assert.equal(code, 0);
  assert.deepEqual(folders, [repository]);
});

test("auth beads prints bdMissing and its fix and exits 1 when bd isn't installed", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  initializeBeads(repository);
  stubBd(t, { installed: false });
  runIn(t, repository);
  const { code, err } = await auth(t);
  assert.equal(code, 1);
  assert.match(err, /The Beads CLI \(bd\) isn't installed/);
  assert.match(err, /Install it/);
});

test("auth beads prints beadsNotInitialized and its fix and exits 1 without a Beads database", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  stubBd(t);
  runIn(t, repository);
  const { code, err } = await auth(t);
  assert.equal(code, 1);
  assert.match(err, /This repository has no Beads database/);
  assert.match(err, /bd init/);
});

test("--help lists auth beads", async (t) => {
  const out = [];
  t.mock.method(console, "log", (line) => out.push(line));
  assert.equal(await main(["--help"]), 0);
  assert.match(out.join("\n"), /auth <tracker>[\s\S]*beads/);
});

async function authInit(t) {
  const err = [];
  t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(["auth", "beads", "--init"]);
  return { code, err: err.join("\n") };
}

// Stubs `bd`, whose init makes the database's metadata, recording each command it runs.
function stubBdInit(t) {
  const commands = [];
  stubHerdr(t, {
    exec: async (command, args, options) => {
      if (command !== "bd") return defaults.exec(command, args, options);
      commands.push(args);
      if (args[0] === "init") initializeBeads(options.cwd);
      return { code: 0, stdout: "bd version 1.3.4\n", stderr: "" };
    },
  });
  return commands;
}

test("auth beads --init makes a missing database named with the main checkout's folder initials", async (t) => {
  const repository = createRepository(temporaryFolder(t), { name: "astro-escape" });
  const commands = stubBdInit(t);
  runIn(t, repository);
  const { code, err } = await authInit(t);
  assert.equal(code, 0, err);
  const init = commands.find((args) => args[0] === "init");
  assert.deepEqual(init.slice(-2), ["--prefix", "ae"]);
});

test("auth beads --init leaves an existing database as it is", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  initializeBeads(repository);
  const commands = stubBdInit(t);
  runIn(t, repository);
  const { code } = await authInit(t);
  assert.equal(code, 0);
  assert.ok(!commands.some((args) => args[0] === "init"));
});
