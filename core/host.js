// The environment core/ runs in, which core defines and its runner provides with setHost before calling it: the
// issues CLI a Node host (cli/node-host.js), and the Herdr mod a host built on the app (mod/host.js), which reaches
// checkouts on other machines through `on`. Core's modules import these delegates rather than any app's module.

/**
 * @typedef {{ code: number, stdout: string, stderr: string }} ExecResult
 * @typedef {{
 *   exec(command: string, args?: string[], options?: { cwd?: string, on?: string | null, timeout?: number }): Promise<ExecResult>,
 *   readTextFile(path: string, options?: { on?: string | null }): Promise<string | null>,
 *   writeTextFile(path: string, text: string, expected: string | null): Promise<null>,
 *   folderNames(path: string): Promise<string[]>,
 *   home(): string,
 *   appHome(): string,
 * }} Host
 */

/** @type {Host | null} */
let current = null;

/** @param {Host} host */
export function setHost(host) {
  current = host;
}

function host() {
  if (!current) throw new Error("core/host.js: setHost was not called before core ran");
  return current;
}

// Runs a program, on another machine when `on` names one, resolving with its exit code and output even when it
// fails; rejects when it can't start or runs too long.
/** @type {Host["exec"]} */
export const exec = (command, args, options) => host().exec(command, args, options);

// A text file's contents, or null when it doesn't exist.
/** @type {Host["readTextFile"]} */
export const readTextFile = (path, options) => host().readTextFile(path, options);

// Writes only when the file still holds `expected` (null: when it doesn't exist), replacing it atomically.
/** @type {Host["writeTextFile"]} */
export const writeTextFile = (path, text, expected) => host().writeTextFile(path, text, expected);

// The names in a folder on this computer, rejecting when it can't be read.
/** @type {Host["folderNames"]} */
export const folderNames = (path) => host().folderNames(path);

export const home = () => host().home();

// Herdr's own folder, where settings lived before they moved to ~/.config/issues.
export const appHome = () => host().appHome();
