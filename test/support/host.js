// The host core/ runs on under test (test/support/register.js sets it): the CLI's Node host, with exec replaceable
// for one test by stubHost. Tests import this file by its path, which is the same module.
import { homedir } from "node:os";
import { join } from "node:path";
import { nodeHost } from "../../cli/node-host.js";

export const defaults = { exec: nodeHost.exec };
let current = { ...defaults };

export const testHost = { ...nodeHost, exec: (...args) => current.exec(...args) };

// Replaces exec until the test `t` ends.
export function stubHost(t, replacements) {
  current = { ...defaults, ...replacements };
  t.after(() => {
    current = { ...defaults };
  });
}

// Stubs as stubHost does, adding to counts.announcements each time the shared context's changed stamp is touched,
// which tells clients an issue changed.
export function stubHostCountingAnnouncements(t, counts, replacements = {}) {
  const stamp = join(homedir(), ".config/issues/changed");
  const exec = replacements.exec ?? defaults.exec;
  stubHost(t, {
    ...replacements,
    exec: (command, args, options) => {
      if (command === "touch" && args[0] === stamp) counts.announcements++;
      return exec(command, args, options);
    },
  });
}
