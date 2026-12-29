// What Claude Code's sessions are doing in a repository's worktrees, through the claude CLI.
import { claudeSessions, isInside } from "../claude-sessions.js";
import { run } from "./run.js";

const parseWorktrees = (output) =>
  output
    .trim()
    .split("\n\n")
    .map((entry) => ({
      folder: entry.match(/^worktree (.*)$/m)?.[1],
      branch: entry.match(/^branch refs\/heads\/(.*)$/m)?.[1] ?? null,
    }));

function activityOf({ kind, state, status }) {
  if (kind === "background") return { working: "working", blocked: "waiting" }[state] ?? null;
  return status === "busy" ? "working" : null;
}

// Worktrees can be nested, such as those in the main checkout's .claude/worktrees.
const worktreeHolding = (folder, worktrees) =>
  worktrees
    .filter((worktree) => isInside(folder, worktree.folder))
    .reduce((deepest, each) => (deepest?.folder.length > each.folder.length ? deepest : each), null);

function sessionsByBranch(sessionList, worktrees) {
  const [mainCheckout] = worktrees;
  const sessions = new Map();
  for (const session of sessionList) {
    if (session.state === "stopped") continue;
    const worktree = worktreeHolding(session.cwd, worktrees);
    if (!worktree?.branch || worktree === mainCheckout) continue;
    sessions.set(worktree.branch, [
      ...(sessions.get(worktree.branch) ?? []),
      { ...session, worktree: worktree.folder },
    ]);
  }
  return sessions;
}

const firstOf = (activities) => ["waiting", "working"].find((each) => activities.includes(each)) ?? null;

// Claude Code gives a status only to a session whose process is running.
const runningOrEnded = (sessions) => {
  const running = sessions.filter(({ status }) => status);
  return running.length ? running : sessions;
};

// Only a background session has an ID to attach to, so one of those is preferred to an interactive session.
function agentOf(sessions) {
  const background = sessions.filter(({ kind, id }) => kind === "background" && id);
  const foremost = firstOf(background.map(activityOf));
  const attachable = background
    .filter((session) => activityOf(session) === foremost)
    .reduce((latest, each) => (latest?.startedAt > each.startedAt ? latest : each), null);
  return {
    activity: firstOf(sessions.map(activityOf)),
    sessionId: attachable?.id ?? null,
    worktree: sessions[0].worktree,
  };
}

export function claudeAgents(runCommand = run) {
  const { list } = claudeSessions(runCommand);

  // Maps a branch to its agent, and is empty without Claude Code. An agent's activity is "waiting", "working" or null,
  // and its sessionId is null when it only runs in a terminal of its own.
  async function agentsByBranch(root) {
    const sessionList = await list(root, { finished: true });
    if (sessionList === null) return new Map();
    const worktreeList = await runCommand("git", ["worktree", "list", "--porcelain"], { cwd: root });
    const sessions = sessionsByBranch(sessionList, parseWorktrees(worktreeList));
    return new Map([...sessions].map(([branch, branchSessions]) => [branch, agentOf(runningOrEnded(branchSessions))]));
  }

  return { agentsByBranch };
}
