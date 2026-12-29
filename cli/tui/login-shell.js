// Reads what the person's shell sets up, which the panel's own environment can lack: where a command is on the PATH, and
// environment variables.
import { spawn } from "node:child_process";
import { basename } from "node:path";

const TIMEOUT = 10_000;
const MARKER = "issues-tui-found:";
const FOUND = new RegExp(`^${MARKER}(.*)\n`, "m");
const SEPARATOR = "\x1f";

// The person's shell only sets up the environment, and sh does the lookup, so any shell's syntax and aliases work.
function lookup(expressions) {
  const format = expressions.map(() => "%s").join("\\037");
  const values = expressions.map((expression) => `"${expression}"`).join(" ");
  return `exec /bin/sh -c 'printf "\\n${MARKER}${format}\\n" ${values}'`;
}

// Many people add folders in files that only an interactive shell reads. That shell would take over the panel's
// terminal, so it's detached: it runs in a session of its own, which has no terminal.
function evaluateInLoginShell(expressions, description) {
  const shell = process.env.SHELL || "/bin/sh";
  const child = spawn(shell, ["-lic", lookup(expressions)], {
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
      fail(`${basename(shell)} took too long to find ${description}`);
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
      resolve(found[1].split(SEPARATOR));
    });
    child.on("error", () => fail(`Can't run ${shell} to find ${description}`));
    child.on("close", () => fail(`${basename(shell)} ended before it could find ${description}`));
  });
}

export async function findInLoginShell(command) {
  const [path] = await evaluateInLoginShell([`$(command -v ${command})`], command);
  return path || null;
}

// The variables' values by name, each empty when it isn't set.
export async function loginShellVariables(names) {
  const expressions = names.map((name) => `$${name}`);
  const values = await evaluateInLoginShell(expressions, expressions.join(", "));
  return Object.fromEntries(names.map((name, index) => [name, values[index]]));
}
