// Writes and reads the issues CLI's issues.json (trackers/setting.js) and the panel's own issues-panel.json
// (panel-settings.js) in the tests' temporary home.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { settingsPath } from "../../core/trackers/setting.js";
import { panelSettingsPath } from "../../mod/panel-settings.js";

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

export const writeSettings = (settings) => writeJson(settingsPath(), settings);
export const writePanelSettings = (settings) => writeJson(panelSettingsPath(), settings);
export const readSettings = () => JSON.parse(readFileSync(settingsPath(), "utf8"));
export const readPanelSettings = () => JSON.parse(readFileSync(panelSettingsPath(), "utf8"));

// Removes both files, so a test starts from neither.
export function removeSettingsFiles() {
  rmSync(settingsPath(), { force: true });
  rmSync(panelSettingsPath(), { force: true });
}
