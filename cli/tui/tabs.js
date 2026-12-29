// Opens and focuses issues' tabs through the adapter (index.js), and builds the shell commands those tabs run.

// A shell replaces itself with its last command and never takes the terminal back, so the last command is a no-op.
const RUN_THEN_SHELL = `ISSUE_ID=$2 "\${SHELL:-/bin/sh}" -lic "$1
:"; exec "\${SHELL:-/bin/sh}" -l`;
const ATTACH_OR_SHELL = `AGENT_ID=$1 exec "\${SHELL:-/bin/sh}" -lic 'claude attach "$AGENT_ID" || exec "$SHELL" -l'`;

// An ID such as #41 reaches the command through $ISSUE_ID, so a shell never reads it as syntax.
export const issueCommandArgv = (template, issueId) => [
  "sh",
  "-c",
  RUN_THEN_SHELL,
  "sh",
  template.replaceAll("<issueId>", "$ISSUE_ID"),
  issueId,
];

export const attachArgv = (sessionId) => ["sh", "-c", ATTACH_OR_SHELL, "sh", sessionId];

export function issueTabs(adapter) {
  async function focusOrOpen(issueId, folder, command) {
    if (await adapter.focusTab({ name: issueId, folder })) return { created: false };
    await adapter.openTab({ name: issueId, folder, command });
    return { created: true };
  }

  return {
    openIssue: (issueId, worktree, commandTemplate) =>
      focusOrOpen(issueId, worktree, issueCommandArgv(commandTemplate, issueId)),
    openAgent: (issueId, worktree, sessionId) => focusOrOpen(issueId, worktree, attachArgv(sessionId)),
    focusWorktree: async (issueId, worktree) =>
      (await adapter.focusTab({ name: issueId, folder: worktree })) ||
      adapter.focusTab({ name: null, folder: worktree }),
  };
}
