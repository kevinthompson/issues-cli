# Working in this repository

This repository holds the `issues` CLI and the modules it runs, which clients also import from the package to apply the same rules.

## Layout

Each file opens with a comment saying what it does; read that before changing it. A change that adds a file or a command describes it in that file's opening comment (or `USAGE` in `cli/main.js`), not here, unless it adds a top-level folder.

- `core/`: the trackers, issue rules, merging, worktrees and the context the tools share. Its modules never reach their environment directly: running commands (on another machine with `on`), text files and the home folder come from the host `host.js` defines, which each runner provides with `setHost`. `index.js` exports everything the package's main entry offers, and `jsconfig.json` is the type-check configuration.
- `core/trackers/`: the backends for Linear, GitHub Issues and Beads, all returning the shapes `index.js` documents; `setting.js` reads each repository's entry in `~/.config/issues/issues.json`.
- `bin/issues` and `cli/`: the CLI, which runs `core/` on the Node host `cli/node-host.js` provides. `issues --help` lists its commands.
- `test/`: `npm test`'s tests; `test/support/` runs `core/` on a host whose commands a test can replace, and isolates the tests from the person's home folder, git configuration and Keychain.
- `scripts/`: the pre-commit hook and the shell-script check.

## Releases

Clients pin a version with a GitHub tag, `github:kevinthompson/issues-cli#vX.Y.Z`, and nothing is published to the npm registry. The package's `exports` in `package.json` are its public interface: a change to what they export, or to the shapes `core/trackers/index.js` documents, is a breaking change for clients that bundle them. To release, bump `version` in `package.json` (major for a breaking change, minor for new behavior, patch for fixes), commit it, and tag the commit `v<version>`.

## Checks before committing

- A commit runs `scripts/pre-commit`, which `npm run setup-hooks` installs as the git hook through simple-git-hooks, once per clone. The package has no `prepare` script: npm links a global install from git to a temporary clone it then deletes when the package has one. It runs lint-staged (`lint-staged.config.js`) on the staged files: ESLint and Prettier on JavaScript, Prettier on JSON and Markdown, the type check once when any `core/` JavaScript is staged, and `scripts/check-shell` (`bash -n`, plus `shellcheck` when installed) on the shell scripts. A failing check refuses the commit. A new worktree starts without `node_modules/`, so the hook runs `npm ci` first.
- `npm run check` runs the format check, lint, type check, tests and shell checks over the whole repository.
- `bin/issues --help` runs the CLI from the checkout.

## Conventions

- Commits follow Conventional Commits, with the scope naming the area changed, such as `config`, `worktree`, `github` or `linear`.
- Each commit is one vertical slice: it does one thing end to end, and the subjects read in order explain the change.
- Any default the CLI applies, such as a setting's, is an `issues.json` setting with a default, checked in `core/trackers/setting.js` and read with `issues setting <key>`; nothing hard-codes one.
- Call `approval`, `onApproval` and `waitForChecks` the approval settings. Never use "land", "lands" or "landing" in the CLI or the docs: say a branch is approved, merged into main or has its pull request opened.
