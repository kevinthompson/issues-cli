// The host core/ runs on in the issues CLI (core/host.js), for this computer only: a call with a machine (`on`)
// rejects, since the CLI doesn't reach other machines.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

function refuseRemote(on) {
  if (on != null) throw new Error(`the issues CLI can't reach another machine (${on})`);
}

export const home = () => homedir();
export const appHome = () => process.env.HERDR_APP_HOME || join(homedir(), ".config/herdr-app");

export function exec(command, args = [], { cwd, on = null, timeout = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    refuseRemote(on);
    const options = { cwd, timeout: Math.min(timeout, MAX_TIMEOUT_MS), maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" };
    execFile(command, args, options, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr });
      if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
      reject(error);
    });
  });
}

export async function readTextFile(path, { on = null } = {}) {
  refuseRemote(on);
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function writeTextFile(path, text, expected) {
  const current = await readTextFile(path);
  if (current !== expected) throw new Error(`${path} changed since it was read`);
  const temporary = join(dirname(path), `.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(temporary, text, "utf8");
  await rename(temporary, path);
  return null;
}

export const folderNames = (path) => readdir(path);

export const nodeHost = { exec, readTextFile, writeTextFile, folderNames, home, appHome };
