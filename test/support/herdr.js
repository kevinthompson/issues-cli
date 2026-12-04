// The `herdr` module the mod's modules load under test: the issues CLI's Node host for commands and files, with
// exec replaceable for one test by stubHerdr, and the app's spaces, panes, layout, commands and shared values,
// which the CLI never needs, standing in empty and replaceable the same way. core/ runs on the mod's host built on
// this module (test/support/register.js), so a stubbed exec reaches core's modules too. Tests import this file by
// its path, which is the same module.
import { homedir } from "node:os";
import { join } from "node:path";
import * as shim from "../../cli/node-host.js";

export { appHome, home, readTextFile, writeTextFile } from "../../cli/node-host.js";

export const defaults = {
  exec: shim.exec,
  spaces: () => [],
  panes: () => [],
  focused: () => null,
  layout: () => null,
  run: () => null,
  shared: () => undefined,
  setShared: () => null,
  terminals: () => [],
  hc: async () => ({ code: 1, stdout: "", stderr: "" }),
  openOverlay: () => null,
  closeOverlay: () => null,
  props: () => ({}),
  theme: () => ({}),
  settings: () => ({}),
  updates: () => ({ app: { version: "0.0.0" } }),
  watchFolder: () => Object.assign(new Promise(() => {}), { cancel: () => {} }),
};
let current = { ...defaults };

export const exec = (...args) => current.exec(...args);
export const spaces = () => current.spaces();
export const panes = () => current.panes();
export const focused = () => current.focused();
export const layout = () => current.layout();
export const run = (...args) => current.run(...args);
export const shared = (...args) => current.shared(...args);
export const setShared = (...args) => current.setShared(...args);
export const terminals = () => current.terminals();
export const hc = (...args) => current.hc(...args);
export const openOverlay = (...args) => current.openOverlay(...args);
export const closeOverlay = (...args) => current.closeOverlay(...args);
export const props = (...args) => current.props(...args);
export const theme = (...args) => current.theme(...args);
export const settings = (...args) => current.settings(...args);
export const updates = () => current.updates();
export const watchFolder = (...args) => current.watchFolder(...args);

// Replaces any of exec, spaces, panes, focused, layout, run, shared, setShared, terminals, hc, openOverlay, closeOverlay, props, theme, settings, updates and watchFolder until the test `t` ends.
export function stubHerdr(t, replacements) {
  current = { ...defaults, ...replacements };
  t.after(() => {
    current = { ...defaults };
  });
}

// Stubs as stubHerdr does, adding to counts.announcements each time the shared context's changed stamp is touched,
// which tells the panels an issue changed.
export function stubHerdrCountingAnnouncements(t, counts, replacements = {}) {
  const stamp = join(homedir(), ".config/issues/changed");
  const exec = replacements.exec ?? defaults.exec;
  stubHerdr(t, {
    ...replacements,
    exec: (command, args, options) => {
      if (command === "touch" && args[0] === stamp) counts.announcements++;
      return exec(command, args, options);
    },
  });
}
