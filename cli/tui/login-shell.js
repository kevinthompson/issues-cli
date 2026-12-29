// Finds a command on the PATH that the person's shell sets up, which the panel's own PATH can lack.
import { spawn } from "node:child_process";
import { basename } from "node:path";

const TIMEOUT = 10_000;
const MARKER = "issues-tui-found:";
const FOUND = new RegExp(`^${MARKER}(.*)\n`, "m");
// The person's shell only sets the PATH, and sh does the lookup, so any shell's syntax and aliases work.
const lookup = (command) => `exec /bin/sh -c 'printf "\\n${MARKER}%s\\n" "$(command -v ${command})"'`;

// Many people add folders in files that only an interactive shell reads. That shell would take over the panel's
// terminal, so it's detached: it runs in a session of its own, which has no terminal.
export function findInLoginShell(command) {
  const shell = process.env.SHELL || "/bin/sh";
  const child = spawn(shell, ["-lic", lookup(command)], {
    cwd: "/",
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The shell has already ended.
      }
      fail(`${basename(shell)} took too long to find ${command}`);
    }, TIMEOUT);
    const finish = () => {
      clearTimeout(timer);
      child.stdout.destroy();
    };
    const fail = (message) => {
      finish();
      reject(new Error(message));
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const found = output.match(FOUND);
      if (!found) return;
      finish();
      resolve(found[1] || null);
    });
    child.on("error", () => fail(`Can't run ${shell} to find ${command}`));
    child.on("close", () => fail(`${basename(shell)} ended before it could find ${command}`));
  });
}
