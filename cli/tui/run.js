// Runs a program for the TUI, resolving with its output and rejecting with one line that says what went wrong.
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { clean } from "./text.js";

const MAX_OUTPUT = 32 * 1024 * 1024;

function failure(command, error, stderr) {
  const name = basename(command);
  if (error.killed) return new Error(`${name} took too long`);
  if (error.code === "ENOENT") {
    const message = `Can't run ${name}: it isn't installed, or the folder is gone`;
    return Object.assign(new Error(message), { code: error.code });
  }
  const firstLine = stderr.split("\n").find((line) => line.trim()) ?? error.message;
  return new Error(clean(firstLine).replace(/^(?:error|fatal): /i, ""));
}

export const run = (command, args, { cwd, timeout = 60_000 } = {}) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { cwd, timeout, maxBuffer: MAX_OUTPUT }, (error, stdout, stderr) => {
      if (error) reject(failure(command, error, stderr));
      else resolve(stdout);
    });
  });
