import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { linearKeyPath, linearTeams } from "../core/trackers/linear.js";
import { forgetLookups } from "../core/lookups.js";
import { main } from "../cli/main.js";
import { saveLinearKeyFile } from "./support/linear-key.js";
import { temporaryFolder } from "./support/repository.js";

const startingFolder = process.cwd();

beforeEach(() => {
  rmSync(linearKeyPath(), { force: true });
  forgetLookups();
});
afterEach(() => process.chdir(startingFolder));

// Answers Linear's API with `teams`, recording the API key each request sends.
function stubLinearTeams(t, teams) {
  const keysSent = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    keysSent.push(options.headers.Authorization);
    const data = { teams: { nodes: teams } };
    return { status: 200, ok: true, text: async () => JSON.stringify({ data }) };
  });
  return keysSent;
}

const TEAMS = [
  { key: "SRV", name: "Services", id: "team-srv" },
  { key: "CAL", name: "Calendar", id: "team-cal" },
];

// Runs the CLI in a folder that isn't a git repository, returning its exit status and what it printed.
async function runIssues(t, args) {
  process.chdir(temporaryFolder(t));
  const printed = { stdout: [], stderr: [] };
  t.mock.method(console, "log", (line) => printed.stdout.push(line));
  t.mock.method(console, "error", (line) => printed.stderr.push(line));
  const status = await main(args);
  return { status, stdout: printed.stdout.join("\n"), stderr: printed.stderr.join("\n") };
}

test("linearTeams lists the teams the saved key can see as { key, name }, by name", async (t) => {
  saveLinearKeyFile("lin_api_test");
  const keysSent = stubLinearTeams(t, TEAMS);
  assert.deepEqual(await linearTeams(), [
    { key: "CAL", name: "Calendar" },
    { key: "SRV", name: "Services" },
  ]);
  assert.deepEqual(keysSent, ["lin_api_test"]);
});

test("issues teams prints each team's key and name outside any repository", async (t) => {
  saveLinearKeyFile("lin_api_test");
  stubLinearTeams(t, TEAMS);
  const { status, stdout } = await runIssues(t, ["teams"]);
  assert.equal(status, 0);
  assert.equal(stdout, "CAL\tCalendar\nSRV\tServices");
});

test("issues teams --json prints [{ key, name }]", async (t) => {
  saveLinearKeyFile("lin_api_test");
  stubLinearTeams(t, TEAMS);
  const { status, stdout } = await runIssues(t, ["teams", "--json"]);
  assert.equal(status, 0);
  assert.deepEqual(JSON.parse(stdout), [
    { key: "CAL", name: "Calendar" },
    { key: "SRV", name: "Services" },
  ]);
});

test("issues teams without an API key prints auth linear's problem and fix and exits 1", async (t) => {
  const keysSent = stubLinearTeams(t, TEAMS);
  const teams = await runIssues(t, ["teams"]);
  const auth = await runIssues(t, ["auth", "linear"]);
  assert.equal(teams.status, 1);
  assert.equal(teams.stderr, auth.stderr);
  assert.match(teams.stderr, /No Linear API key/);
  assert.deepEqual(keysSent, []);
});
