// Writes and reads the issues CLI's issues.json (trackers/setting.js) in the tests' temporary home.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { settingsPath } from "../../core/trackers/setting.js";

export function writeSettings(settings) {
  mkdirSync(dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(settings));
}

export const readSettings = () => JSON.parse(readFileSync(settingsPath(), "utf8"));

// Removes the file, so a test starts without one.
export const removeSettingsFiles = () => rmSync(settingsPath(), { force: true });
