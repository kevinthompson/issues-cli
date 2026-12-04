import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { appHome } from "../cli/herdr.js";
import { forgetLookups } from "../mod/lookups.js";
import { pollSettings, saveTopLevelSettings, settingsPath } from "../mod/trackers/setting.js";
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
  const settings = { repos: { [repository]: { tracker: "github", repo: "owner/name", pollSeconds: 45 } } };
  writeJson(unmovedPath(), settings);

  assert.equal((await pollSettings({ root: repository, on: null })).pollSeconds, 45);
  assert.equal(existsSync(unmovedPath()), false);
  assert.deepEqual(readJson(settingsPath()), settings);
});

test("with both files, the settings come from the new one and the old one is left alone", async (t) => {
  const repository = createRepository(temporaryFolder(t));
  writeJson(settingsPath(), { pollSeconds: 30, repos: {} });
  writeJson(unmovedPath(), { pollSeconds: 90, repos: {} });

  assert.equal((await pollSettings({ root: repository, on: null })).pollSeconds, 30);
  assert.deepEqual(readJson(unmovedPath()), { pollSeconds: 90, repos: {} });
});

test("saving a setting when only the old file exists keeps its other entries", async () => {
  const repos = { "~/Code/app": { tracker: "beads" } };
  writeJson(unmovedPath(), { close: "auto", repos });

  await saveTopLevelSettings({ pollSeconds: 120 });

  assert.deepEqual(readJson(settingsPath()), { close: "auto", pollSeconds: 120, repos });
  assert.equal(existsSync(unmovedPath()), false);
});

test("saving a setting without either file creates the new folder", async () => {
  await saveTopLevelSettings({ pollSeconds: 120 });

  assert.deepEqual(readJson(settingsPath()), { pollSeconds: 120 });
});
