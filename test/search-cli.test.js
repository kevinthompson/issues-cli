import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { useTracker } from "./support/tracker.js";
import { createRepository, temporaryFolder } from "./support/repository.js";

const { main } = await import("../cli/main.js");

const startingFolder = process.cwd();
afterEach(() => process.chdir(startingFolder));

const FOUND = [
  { id: "CORE-1", status: "triage", title: "Search the tracker", body: "", priority: 0, labels: [], blockedBy: [] },
  { id: "CORE-2", status: "backlog", title: "List issues", body: "search", priority: 0, labels: [], blockedBy: [] },
];

// A tracker in a fresh repository whose search finds FOUND, recording the words each search is given.
function stubbedTracker(t) {
  const searches = [];
  useTracker(t, {
    kind: "linear",
    name: "Linear",
    team: "CORE",
    async search(words) {
      searches.push(words);
      return FOUND;
    },
  });
  process.chdir(createRepository(temporaryFolder(t)));
  return searches;
}

async function run(t, ...args) {
  const out = [],
    err = [];
  t.mock.method(console, "log", (line) => out.push(line));
  t.mock.method(console, "error", (line) => err.push(line));
  const code = await main(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("search prints each issue the tracker finds for the words: ID, status and title", async (t) => {
  const searches = stubbedTracker(t);
  const result = await run(t, "search", "search", "tracker");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "CORE-1\ttriage\tSearch the tracker\nCORE-2\tbacklog\tList issues");
  assert.deepEqual(searches, [["search", "tracker"]]);
});

test("search --json prints the issues as the tracker returns them", async (t) => {
  stubbedTracker(t);
  const result = await run(t, "search", "--json", "search");
  assert.deepEqual(JSON.parse(result.out), FOUND);
});

test("search without words is a usage error", async (t) => {
  const searches = stubbedTracker(t);
  const result = await run(t, "search", "--json");
  assert.equal(result.code, 2);
  assert.equal(result.err, "issues: search needs at least one word");
  assert.deepEqual(searches, []);
});

test("search appears in issues --help", async (t) => {
  const { out } = await run(t, "--help");
  assert.match(out, /^ {2}search <words>\.\.\. \[--json\]/m);
});
