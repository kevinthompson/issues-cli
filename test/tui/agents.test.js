import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeAgents } from "../../cli/tui/agents.js";
import { run } from "../../cli/tui/run.js";

const WORKTREES = `worktree /code/web
HEAD 1
branch refs/heads/main

worktree /work/3
HEAD 2
branch refs/heads/3-search

worktree /work/30
HEAD 3
branch refs/heads/30-login

worktree /code/web/.claude/worktrees/detached
HEAD 4
detached
`;

const background = (cwd, state) => ({ id: "a1", cwd, kind: "background", status: "idle", state });
const interactive = (cwd, status) => ({ cwd, kind: "interactive", status });

const agents = async (sessions) => {
  const runCommand = async (command) => (command === "git" ? WORKTREES : JSON.stringify(sessions));
  return Object.fromEntries(await claudeAgents(runCommand).agentsByBranch("/code/web"));
};
const activity = async (sessions) =>
  Object.fromEntries(
    Object.entries(await agents(sessions))
      .filter(([, agent]) => agent.activity)
      .map(([branch, agent]) => [branch, agent.activity]),
  );

test("working and waiting sessions mark the branch of the worktree they are in", async () => {
  assert.deepEqual(await activity([background("/work/3", "working"), background("/work/30/src", "blocked")]), {
    "3-search": "working",
    "30-login": "waiting",
  });
  assert.deepEqual(await activity([interactive("/work/3", "busy")]), { "3-search": "working" });
});

test("finished, stopped and idle sessions mark nothing", async () => {
  const sessions = [
    background("/work/3", "done"),
    background("/work/3", "stopped"),
    { ...background("/work/3", "done"), status: "busy" },
    interactive("/work/3", "idle"),
  ];
  assert.deepEqual(await activity(sessions), {});
});

test("a waiting session is shown before a working one, in either order", async () => {
  const working = background("/work/3", "working");
  const waiting = background("/work/3", "blocked");
  assert.deepEqual(await activity([working, waiting]), { "3-search": "waiting" });
  assert.deepEqual(await activity([waiting, working]), { "3-search": "waiting" });
});

test("a session in the main checkout, another repository or a detached worktree marks nothing", async () => {
  const folders = ["/code/web", "/code/web/lib", "/other/3", "/work", "/code/web/.claude/worktrees/detached"];
  assert.deepEqual(await agents(folders.map((folder) => background(folder, "working"))), {});
});

test("a finished background session is an agent, and a stopped one isn't", async () => {
  assert.deepEqual(await agents([background("/work/3/src", "done"), background("/work/30", "stopped")]), {
    "3-search": { activity: null, sessionId: "a1", worktree: "/work/3" },
  });
});

test("an interactive session is an agent with no session to attach to", async () => {
  assert.deepEqual(await agents([interactive("/work/3", "idle")]), {
    "3-search": { activity: null, sessionId: null, worktree: "/work/3" },
  });
});

test("the session to attach to is a waiting one, then a working one, then the one started last", async () => {
  const session = (id, state, startedAt) => ({ ...background("/work/3", state), id, startedAt });
  const attachedTo = async (sessions) => (await agents(sessions))["3-search"].sessionId;
  const old = session("old", "done", 1);
  const recent = session("recent", "done", 2);
  const working = session("working", "working", 0);
  const waiting = session("waiting", "blocked", 0);
  assert.equal(await attachedTo([interactive("/work/3", "busy"), old, recent]), "recent");
  assert.equal(await attachedTo([recent, old]), "recent");
  assert.equal(await attachedTo([working, recent]), "working");
  assert.equal(await attachedTo([working, waiting, recent]), "waiting");
});

test("a session whose process has ended is the agent, unless one is still running in the worktree", async () => {
  const ended = { id: "ended", cwd: "/work/3", kind: "background", state: "done", startedAt: 2 };
  const attachedTo = async (running) => {
    const runCommand = async (command, args) => {
      if (command === "git") return WORKTREES;
      return JSON.stringify(args.includes("--all") ? [ended, ...running] : running);
    };
    return (await claudeAgents(runCommand).agentsByBranch("/code/web")).get("3-search").sessionId;
  };
  assert.equal(await attachedTo([]), "ended");
  assert.equal(await attachedTo([{ ...background("/work/3", "done"), startedAt: 1 }]), "a1");
  assert.equal(await attachedTo([interactive("/work/3", "busy")]), null);
});

const FOUND = { "3-search": { activity: "working", sessionId: "a1", worktree: "/work/3" } };

// Runs the real claude lookup with a PATH that lacks claude and a login shell whose startup file is `profile`.
async function withLoginShell(t, { profile, claude = `echo '${JSON.stringify([background("/work/3", "working")])}'` }) {
  const home = await mkdtemp(join(tmpdir(), "issues-tui-"));
  const { PATH, HOME, SHELL } = process.env;
  t.after(async () => {
    Object.assign(process.env, { PATH, HOME });
    if (SHELL === undefined) delete process.env.SHELL;
    else process.env.SHELL = SHELL;
    await rm(home, { recursive: true });
  });
  Object.assign(process.env, { PATH: "/usr/bin:/bin", HOME: home, SHELL: "/bin/sh" });
  await writeFile(join(home, "claude"), `#!/bin/sh\n${claude}\n`);
  await chmod(join(home, "claude"), 0o755);
  await writeFile(join(home, ".profile"), `echo run >> "$HOME/starts"\n${profile}\n`);
  const runCommand = async (command, ...rest) => (command === "git" ? WORKTREES : run(command, ...rest));
  const { agentsByBranch } = claudeAgents(runCommand);
  return {
    check: async () => Object.fromEntries(await agentsByBranch("/")),
    shellStarts: async () => (await readFile(join(home, "starts"), "utf8")).trim().split("\n").length,
  };
}

const ADD_CLAUDE = 'PATH="/usr/bin:/bin:$HOME"';
const LEAVE_OUT_CLAUDE = 'PATH="/usr/bin:/bin"';

test("claude is found through the login shell, once, whatever its startup files print", async (t) => {
  const profile = `${ADD_CLAUDE}\necho "Welcome to /bin/claude"\nprintf "no newline"`;
  const { check, shellStarts } = await withLoginShell(t, { profile });
  assert.deepEqual(await check(), FOUND);
  assert.deepEqual(await check(), FOUND);
  assert.equal(await shellStarts(), 1);
});

test("claude is found when only an interactive shell adds its folder", async (t) => {
  const { check } = await withLoginShell(t, {
    profile: `case $- in *i*) ${ADD_CLAUDE};; *) ${LEAVE_OUT_CLAUDE};; esac`,
  });
  assert.deepEqual(await check(), FOUND);
});

test("there are no agents when the login shell doesn't find claude either", async (t) => {
  const { check, shellStarts } = await withLoginShell(t, { profile: LEAVE_OUT_CLAUDE });
  assert.deepEqual(await check(), {});
  assert.deepEqual(await check(), {});
  assert.equal(await shellStarts(), 1);
});

test("a login shell that ends before the lookup is an error, not a missing claude", async (t) => {
  const { check } = await withLoginShell(t, { profile: "exit 0" });
  await assert.rejects(check(), { message: "sh ended before it could find claude" });
});

test("a claude found by the login shell that fails is an error", async (t) => {
  const { check } = await withLoginShell(t, { profile: ADD_CLAUDE, claude: "echo 'Not logged in' >&2; exit 1" });
  await assert.rejects(check(), { message: "Not logged in" });
});

test("unreadable sessions and unlisted worktrees are errors", async () => {
  const check = (runCommand) => claudeAgents(runCommand).agentsByBranch("/code/web");
  const unreadable = { message: "claude printed something unreadable" };
  await assert.rejects(
    check(async (command) => (command === "git" ? WORKTREES : "Unknown command")),
    unreadable,
  );
  await assert.rejects(
    check(async (command) => (command === "git" ? WORKTREES : "{}")),
    unreadable,
  );
  const withoutWorktrees = async (command) => {
    if (command === "git") throw new Error("not a git repository");
    return "[]";
  };
  await assert.rejects(check(withoutWorktrees), { message: "not a git repository" });
});
