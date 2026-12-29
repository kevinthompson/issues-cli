// Runs a program that takes over the TUI's terminal, such as an editor. The caller stops using the terminal first. The
// terminal's modes are put back when the program ends, since one that crashes leaves its own behind and Node would take
// those for the person's.
import { spawn, spawnSync } from "node:child_process";

const MAX_STOPPING_TIME = 1000;

const stty = (argument) =>
  spawnSync("stty", [argument], { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" }).stdout?.trim();

// `ended` resolves with the program's { code, signal }, and rejects when it can't be started.
export function startInForeground(command, args, env) {
  const modes = stty("-g");
  const child = spawn(command, args, { stdio: "inherit", env });
  const ended = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve({ code, signal }));
  }).finally(() => modes && stty(modes));

  async function stop() {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), MAX_STOPPING_TIME);
    await ended.catch(() => {});
    clearTimeout(timer);
  }

  return { ended, stop };
}
