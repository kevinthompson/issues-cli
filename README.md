# issues

`issues` works a repository's issues from the command line, wherever they're tracked: a Linear team, GitHub Issues or a local [Beads](https://github.com/steveyegge/beads) database. It reads and changes issues, opens a worktree on an issue's branch, merges it into main and checks the work is finished, applying the same rules for every tracker. Scripts and other tools build on it, and the package's modules let a client bundle the same rules.

## Installation

The CLI needs Node.js 22.15 or later and git. Install a tagged version from GitHub:

```sh
npm install -g github:kevinthompson/issues-cli#v1.0.0
issues --help
```

Each tracker needs its own tools and credentials:

- **Linear**: a personal API key, created in Linear under Settings → Account → Security & access ([linear.app/settings/account/security](https://linear.app/settings/account/security)). Save it as `"apiKey"` in `~/.config/issues/linear.json`, `{ "apiKey": "lin_api_…" }`, readable only by you, or set `LINEAR_API_KEY` in your shell profile; a key in the file takes precedence. If a dotfiles repository tracks `~/.config/issues/`, add `linear.json` to its `.gitignore`.
- **GitHub**: the GitHub CLI, signed in with `gh auth login`.
- **Beads**: the `bd` CLI (`brew install beads`) and a database in the repository's main checkout, which `issues auth beads --init` makes.

`issues auth <tracker>` checks what a tracker needs and prints the fix when something is missing.

## Using it as a package

Clients pin a version with a GitHub tag rather than the npm registry, `"issues-cli": "github:kevinthompson/issues-cli#v1.0.0"`, and import:

- `issues-cli`: the trackers, issue rules, merging, worktrees and shared context (`core/index.js`);
- `issues-cli/host`: `setHost`, which a client calls with its own host before using the modules above (`core/host.js` describes a host);
- `issues-cli/node-host`: the host the CLI runs on, for this computer;
- `issues-cli/tui`: `runTui`, which starts the [TUI](#the-tui) connected to a terminal app;
- `issues-cli/cli` and `issues-cli/bin/issues`: the CLI itself, for a client that bundles it.

## Commands

Run the commands in any checkout of a repository. `issues --help` describes each one and its options.

| Command                                                     | What it does                                                                                        |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `tui`                                                       | Open the issues panel (see [The TUI](#the-tui)).                                                    |
| `tracker`                                                   | Print the tracker the repository's issues live in.                                                  |
| `show <id>`                                                 | Print an issue: title, status, labels, blockers, branch, pull requests and body.                    |
| `branch <id>`                                               | Print the branch an issue is worked on.                                                             |
| `setting <key>`                                             | Print one of the repository's settings, with its default applied.                                   |
| `config …`                                                  | Show and change the repository's settings (see [Configuration](#configuration)).                    |
| `auth <tracker>`                                            | Check the credentials a tracker needs.                                                              |
| `context [<words>…]`                                        | Print the tracker, its labels and the issues whose titles share the most words.                     |
| `scopes`, `list [<scope>]`                                  | Print the issue lists the tracker offers, and the open issues in one.                               |
| `publish-scope`, `publish-open`, `published`                | Publish and read the list and issue a client shows, through `~/.config/issues`.                     |
| `announce-change`                                           | Tell clients watching `~/.config/issues` that an issue changed.                                     |
| `start <id>`, `status <id> <status>`                        | Mark an issue in progress, or set its status.                                                       |
| `title <id> <title>`                                        | Change an issue's title; an issue whose work has started stays on its branch.                       |
| `edit <id>`, `check <id>`, `label <id>`                     | Replace an issue's body, check off its task-list items, and add or remove its labels.               |
| `worktree <id>`, `worktree --branch <branch>`               | Create or reuse the worktree on an issue's or a branch's branch and print `cd <path>`.              |
| `merge <id>`, `merge --check <id>`, `merge --verified <id>` | Merge an issue's branch into main and mark the issue done, or check it would merge.                 |
| `finish <id>`                                               | Check an issue's work is finished: nothing uncommitted, and its branch merged or in a pull request. |
| `cleanup <id>`, `cleanup --check <id>`, `cleanup --list`    | Remove a finished issue's worktree, branch and sessions (see [Cleaning up](#cleaning-up)).          |

## Cleaning up

`issues cleanup <id>` removes what a finished issue leaves on this computer: its worktree, its local branch and the finished background [Claude Code](https://code.claude.com) sessions that ran in the worktree, whose conversations Claude Code keeps. It works from any checkout of the repository and prints what it removed. The main checkout and the branch on origin are left alone.

It refuses, changing nothing, and says why, unless:

- the issue is done;
- its branch is merged into main, directly or through a merged pull request;
- the worktree has no uncommitted or untracked files, submodules or git lock, and no other checkout inside it;
- no other Claude session is using the worktree: a background session that is working or waiting for you, or any interactive session. If Claude Code is installed but can't list its sessions, the cleanup is refused too.

Files git ignores, such as `node_modules/`, are deleted with the worktree.

A background session can clean up the worktree it runs in. The command makes its checks, says that the cleanup will follow and exits. Once the session is done, it makes every check again and removes everything. It gives up, removing nothing, when a check no longer passes or the session isn't done within 30 minutes, and writes what happened to `~/.local/share/issues/cleanup.log`.

`issues cleanup --check <id>` only makes the checks, and exits with 0 when the cleanup would go through. `issues cleanup --list --json` prints each worktree on an issue's branch as `{ issue: { id, title, status }, path, branch, canCleanUp, problems }`, where `problems` lists the reasons it can't be cleaned up.

## The TUI

`issues tui`, or just `issues`, opens an issues panel in the terminal. It lists the repository's open issues and refreshes every minute, and whenever `issues` changes an issue. In a repository with no tracker, it offers to set one up: choose Linear and a team, GitHub Issues or Beads.

| Key                | Action                                                     |
| ------------------ | ---------------------------------------------------------- |
| `↑` `↓` or `k` `j` | Select an issue, or scroll an open one                     |
| `enter` or a click | Open the issue                                             |
| `space`            | Collapse the issue's group, or expand a collapsed one      |
| `esc`              | Go back                                                    |
| `s`                | Set the issue's status                                     |
| `p`                | Set the issue's priority, in a tracker that has them       |
| `t`                | Turn the issue's labels on and off                         |
| `e`                | Edit the issue's title and description in your editor      |
| `w`                | Open the issue's agent, or start it (needs a terminal app) |
| `c`                | Clean up a finished issue's worktree                       |
| `r`                | Refresh                                                    |
| `q`                | Close the panel                                            |

Clicking a group's heading also collapses or expands it, and so does `enter` on a collapsed one. Groups stay collapsed until the TUI closes or moves to another repository.

Each group's heading has an icon, and so does each issue, for its status:

| Icon | Status or group                 |
| ---- | ------------------------------- |
| `◇`  | Triage                          |
| `◌`  | Backlog                         |
| `○`  | Todo                            |
| `◐`  | In progress                     |
| `◕`  | In review                       |
| `⊘`  | Blocked (a group, not a status) |
| `✓`  | Done                            |
| `✕`  | Canceled                        |
| `?`  | A status the CLI doesn't know   |

The bars after an issue's ID are its priority: `▂▄▆█` urgent, `▂▄▆` high, `▂▄` medium and `▂` low. An issue without a priority has none. Its labels follow, and a "Blocking" line names the unfinished issues waiting for it.

The headings and the selection are tinted to suit the terminal's background, which the TUI asks the terminal for. When the terminal doesn't answer, or `NO_COLOR` is set, headings are underlined and the selection is inverted instead. `NO_COLOR` also turns off every other color.

An open issue shows its properties, its description and its comments. Headings, lists, code blocks, inline code, bold text and links in its Markdown are formatted, and the rest is shown as typed. A link's address follows its text, and with `NO_COLOR` set, inline code keeps its backticks.

An issue whose worktree has a [Claude Code](https://code.claude.com) session in it shows `● working`, or `● waiting` when a background session is waiting for you. While an issue is open, it's published as `publish-open` does. Quitting while an action is running gives the terminal back at once, and the process ends when the action is done.

`t` opens a menu of the labels the issue can have, with its own checked. `space` or a click turns one on or off, and turning on a Linear label turns off the other from its group. `enter` saves every change, and `esc` cancels them. Beads has no list of labels, so its menu has the issue's and those on the listed issues, and `n` there types a new one.

`e` opens the issue in the editor `$VISUAL` names, or else `$EDITOR`, as a Markdown file: the title on the first line, a blank line, then the description. Save and quit to save what you changed, or quit without changing anything to leave the issue as it is. The editor can have arguments, and one with a window of its own needs the one that makes it wait, as in `code --wait`. When the TUI's environment sets neither variable, or its `PATH` lacks the editor, your login shell's are used.

If the title is empty, the editor exits with an error, saving fails, or the issue's title or description changed in the tracker meanwhile, nothing is saved. The TUI says why and names the file that keeps your text, in a folder of its own under `~/.local/share/issues/edits`, which only you can read. Otherwise the file is removed.

Finished issues that still have a worktree are listed last, under "Finished, with a worktree", each with the reasons it can't be cleaned up, if any. With one of them selected or open, `c` does what [`issues cleanup`](#cleaning-up) does: it makes the same checks, names the worktree, branch and Claude Code sessions it would remove, and removes them when you press `y`. Any other key cancels. When a check fails, it shows every reason and removes nothing.

### Connecting it to a terminal app

By itself, the TUI stays on the repository it was started in and doesn't offer `w`, which needs tabs. A program that wraps it for a terminal app supplies an adapter:

```js
import { runTui } from "issues-cli/tui";

await runTui({
  folder: "/path/to/repository",
  adapter: {
    async openTab({ name, folder, command }) {},
    async focusTab({ name, folder }) {},
    async isShowing() {},
    async folderToFollow() {},
  },
});
```

`runTui` takes over the terminal and ends the process when the TUI closes. It rejects when stdin or stdout isn't a terminal. Its options are all optional:

- `folder`: the folder whose repository to show first, the current folder by default.
- `command`: the shell command a started issue's tab runs, with `<issueId>` standing for the issue's ID. Without it, the repository's [`startCommand`](#startcommand) setting applies.
- `adapter`: the terminal app's actions. An adapter has all four:

| Action                               | What it does                                                                                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openTab({ name, folder, command })` | Opens and focuses a tab called `name` that runs `command`, an array of a program and its arguments, in `folder`.                                                                                              |
| `focusTab({ name, folder })`         | Focuses an open tab called `name`, or any tab when `name` is null, with a terminal in `folder` or a folder inside it. Resolves to `true`, or `false` when there's none. The TUI's own terminal doesn't count. |
| `isShowing()`                        | Resolves to whether the TUI's tab is the one showing. The TUI refreshes and publishes only while it is.                                                                                                       |
| `folderToFollow()`                   | Resolves to the folder whose repository to show, such as the focused terminal's, or `null` to stay on the current one.                                                                                        |

The TUI calls `isShowing` and `folderToFollow` every two seconds. When an action rejects, the TUI shows the error's message and keeps running.

With an adapter, `w` opens the issue's Claude Code session: a background session, even one that has finished, in a new tab that attaches to it, or an interactive one by focusing its tab. When there's no session, `w` asks before starting the issue, which marks it in progress and opens its worktree in a new tab running the start command. An issue that already has a tab gets that tab focused.

## Configuration

The settings live in `~/.config/issues/issues.json`, with one entry per repository under `repos`, keyed by the path of the repository's main checkout with `~` for your home folder, so its worktrees share it. The file holds no secrets. A repository without an entry uses Linear.

```json
{
  "repos": {
    "~/Code/web": { "tracker": "linear", "team": "WEB" },
    "~/Code/notes": { "tracker": "beads" },
    "~/Code/api": { "tracker": "github", "approval": "auto", "onApproval": "pull-request" }
  }
}
```

### The `issues config` command

`issues config` changes the file for you. It validates each value, keeps every other repository's settings, and refuses, changing nothing, a value the file doesn't take.

```sh
issues config show [--json]                 # each setting, and whether it's the repository's own, the top level's or the default
issues config tracker linear <team>         # or: github [<owner/name>], or: beads
issues config set <key> <value> [--all]     # approval, onApproval, waitForChecks, pushAfterMerge, worktreeSetup, worktreeFolder or startCommand
issues config clear <key> [--all]
issues config views [--json]                # a Linear repository's saved views
issues config view add <name> <url>
issues config view remove <name>
```

`set` and `clear` change the repository's entry, which needs a tracker first; `--all` changes the top level instead, for every repository without its own value. `worktreeSetup` is set per repository only.

### `tracker`

`linear`, `github` or `beads`. A `linear` entry also needs `team`, the Linear team's key. A `github` entry can name a repository other than origin's in `repo`, as `owner/name`.

`beads` lists the issues in the repository's own Beads database, which `bd init` makes in the main checkout's `.beads/` folder; every worktree shares it. Beads keeps its database out of git, so changing an issue never makes a commit. Its statuses read as todo (`open` and `blocked`), in progress, backlog (`deferred`) and done (`closed`), plus in review (`in_review`) when the database adds that custom status with `bd config set status.custom "in_review:frozen"`, and its priorities P0 to P4 as Urgent, High, Medium, Low and None.

### `views`

A Linear entry can list saved Linear views as extra issue lists, which `issues scopes` and `issues list` offer beside the team's own. `views` maps each view's name to its URL, which you copy from the browser's address bar with the view open in Linear:

```json
"~/Code/web": {
  "tracker": "linear",
  "team": "WEB",
  "views": { "Checkout bugs": "https://linear.app/acme/view/checkout-bugs-a8875271fcf5" }
}
```

`issues config view add <name> <url>` and `issues config view remove <name>` change them.

### `approval`, `onApproval`, `waitForChecks` and `pushAfterMerge`

These settings say how an issue's branch is approved and reaches main. An issue is done once its branch is in main, whichever you choose. `issues setting <key>` prints each, with its default applied, for scripts and agents to follow.

- `approval`: `ask` (the default) asks for the person's approval before merging or opening a pull request; `auto` goes straight on once the work is verified.
- `onApproval`: `merge` merges the branch into main on this computer, as `issues merge` does; `pull-request` pushes it and opens a pull request. Without the setting, it's `pull-request` when the repository's origin is on GitHub, else `merge`.
- `waitForChecks`: with `onApproval: "pull-request"`, `true` counts the work finished only once the pull request's checks pass; `false` (the default) counts it finished once the pull request is open.
- `pushAfterMerge`: with `onApproval: "merge"`, `true` has `issues merge` push main to the remote it tracks; `false` (the default) leaves main on this computer. When the push fails, the merge and the issue's done status stay, and the error says why.

Each can also go at the top level of `issues.json`, for every repository; a repository's own value wins, and the default applies without either.

The retired `merge` and `complete` settings still work where these aren't set: `merge: "auto"` means `approval: "auto"` and `onApproval: "merge"`; `"review"` means `"ask"` and `"merge"`; `"pull-request"` means `onApproval: "pull-request"`. `complete: "pull-request-passing"` means `waitForChecks: true`, and its other values `false`. Saving any of the new settings removes `merge` and `complete` there.

### `worktreeSetup`

A command `issues worktree` runs once in each worktree it creates, such as one that installs the branch's dependencies; it doesn't run again when it reuses a worktree. It runs through your login shell (`$SHELL -lc`), so it finds the tools on your profile's `PATH`, and its output goes to stderr. When it fails, `issues worktree` says which command failed, keeps the worktree and exits with an error.

```json
"~/Code/web": { "tracker": "linear", "team": "WEB", "worktreeSetup": "npm install" }
```

`issues worktree` copies nothing else into a new worktree. The main checkout is the first path `git worktree list` prints, so the command can copy files git ignores from there.

### `worktreeFolder`

The folder `issues worktree` puts new worktrees under, each at `<worktreeFolder>/<repository>/<branch>`, written with `~` for your home folder. Empty uses `~/.local/share/issues/worktrees`. Set it at the top level for every repository, or in an entry for one repository, which overrides the top level's. A branch that already has a worktree keeps using it wherever it is.

```json
{ "worktreeFolder": "~/worktrees" }
```

### `startCommand`

The command that runs in a new tab when you start an issue in the [TUI](#the-tui), with `<issueId>` standing for the issue's ID. Set it at the top level for every repository, or in an entry for one repository, which overrides the top level's. This is the default:

```json
{ "startCommand": "claude \"/issues:work <issueId>\"" }
```

## Development

```sh
npm ci
npm run setup-hooks
npm run check
```

`AGENTS.md` describes the repository's layout and conventions.

## License

MIT
