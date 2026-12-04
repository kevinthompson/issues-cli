import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { forgetLookups } from "../core/lookups.js";
import { saveTopLevelSettings, settingsPath } from "../core/trackers/setting.js";

test("saving a setting without a settings file creates its folder", async () => {
  forgetLookups();
  rmSync(dirname(settingsPath()), { recursive: true, force: true });

  await saveTopLevelSettings({ pushAfterMerge: true });

  assert.deepEqual(JSON.parse(readFileSync(settingsPath(), "utf8")), { pushAfterMerge: true });
});
