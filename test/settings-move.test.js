import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { appHome } from "../cli/node-host.js";
import { forgetLookups } from "../core/lookups.js";
import { approvalSettings, saveTopLevelSettings, settingsPath } from "../core/trackers/setting.js";
import { createRepository, temporaryFolder } from "./support/repository.js";

const unmovedPath = () => join(appHome(), "issues.json");

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

beforeEach(() => {
  forgetLookups();
  rmSync(dirname(settingsPath()), { recursive: true, force: true });
  rmSync(unmovedPath(), { force: true });
});

test("reading the settings moves an issues.json found only in Herdr's folder", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  const settings = { repos: { [repository]: { tracker: "beads", approval: "auto" } } };
  writeJson(unmovedPath(), settings);

  assert.equal((await approvalSettings({ root: repository, on: null })).approval, "auto");
  assert.equal(existsSync(unmovedPath()), false);
  assert.deepEqual(readJson(settingsPath()), settings);
});

test("with both files, the settings come from the new one and the old one is left alone", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  writeJson(settingsPath(), { approval: "auto", repos: {} });
  writeJson(unmovedPath(), { approval: "ask", repos: {} });

  assert.equal((await approvalSettings({ root: repository, on: null })).approval, "auto");
  assert.deepEqual(readJson(unmovedPath()), { approval: "ask", repos: {} });
});

test("saving a setting when only the old file exists keeps its other entries", async () => {
  const repos = { "~/Code/app": { tracker: "beads" } };
  writeJson(unmovedPath(), { onApproval: "merge", repos });

  await saveTopLevelSettings({ pushAfterMerge: true });

  assert.deepEqual(readJson(settingsPath()), { onApproval: "merge", pushAfterMerge: true, repos });
  assert.equal(existsSync(unmovedPath()), false);
});

test("saving a setting without either file creates the new folder", async () => {
  await saveTopLevelSettings({ pushAfterMerge: true });

  assert.deepEqual(readJson(settingsPath()), { pushAfterMerge: true });
});
