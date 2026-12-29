// Claude Code's sessions on this computer, through the claude CLI, for the TUI (tui/agents.js) and
// `issues cleanup` (cleanup.js).
import { findInLoginShell } from "./tui/login-shell.js";
import { run } from "./tui/run.js";

const LIST_TIMEOUT = 5000;
const MISSING_RETRY_INTERVAL = 60_000;

export const isInside = (folder, parent) => folder === parent || Boolean(folder?.startsWith(`${parent}/`));

function parseSessions(output) {
  try {
    const sessions = JSON.parse(output);
    if (Array.isArray(sessions)) return sessions;
  } catch {
    // Reported below, as other unreadable output is.
  }
  throw new Error("claude printed something unreadable");
}

export function claudeSessions(runCommand = run) {
  let claude = "claude";
  let missingUntil = 0;

  // Null when Claude Code isn't installed.
  async function runClaude(args, options) {
    try {
      return await runCommand(claude, args, options);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (Date.now() < missingUntil) return null;
    const found = await findInLoginShell("claude");
    if (!found) {
      missingUntil = Date.now() + MISSING_RETRY_INTERVAL;
      return null;
    }
    claude = found;
    return runCommand(claude, args, options);
  }

  // The active sessions, and with `finished` the completed background ones too, or null when Claude Code isn't
  // installed.
  async function list(cwd, { finished = false } = {}) {
    const args = ["agents", "--json", ...(finished ? ["--all"] : [])];
    const output = await runClaude(args, { cwd, timeout: LIST_TIMEOUT });
    return output === null ? null : parseSessions(output);
  }

  // Removes a background session from Claude Code's list. Its conversation is kept.
  const remove = (id, cwd) => runClaude(["rm", id], { cwd });

  return { list, remove };
}
