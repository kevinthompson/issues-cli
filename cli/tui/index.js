// `issues tui`: the issues panel, which lists a repository's issues, shows one, sets its status or priority, cleans
// up a finished one's worktree and sets up a tracker. It takes over the terminal it runs in and ends the process when it
// closes. panel.js holds its state, keys and clicks, and view.js draws it.
//
// A terminal app's wrapper starts it with runTui and an adapter, through which it opens tabs and follows the focused
// terminal. Without one, it stays on the repository it started in and doesn't offer what needs tabs.
import { setHost } from "../../core/host.js";
import { nodeHost } from "../node-host.js";
import { claudeAgents } from "./agents.js";
import { BACKGROUND_QUERY, inputReader } from "./input.js";
import { createPanel } from "./panel.js";
import * as tracker from "./tracker.js";

/**
 * What a terminal app does for the TUI. Each action may reject, or throw, with an Error whose message the TUI shows.
 *
 * @typedef {object} Adapter
 * @property {(tab: { name: string, folder: string, command: string[] }) => Promise<void>} openTab
 *   Opens a tab called `name` that runs `command`, a program and its arguments, in `folder`, and focuses it.
 * @property {(tab: { name: string | null, folder: string }) => Promise<boolean>} focusTab
 *   Focuses an open tab with a terminal in `folder` or a folder inside it, and resolves to whether there is one. The
 *   tab must be called `name`, unless that's null. The TUI's own terminal doesn't count.
 * @property {() => Promise<boolean>} isShowing
 *   Resolves to whether the TUI's tab is the one showing. While it isn't, the TUI stops refreshing.
 * @property {() => Promise<string | null>} folderToFollow
 *   Resolves to the folder whose repository to show, such as the focused terminal's, or null to stay where it is.
 */

const TICK_INTERVAL = 2000;
const MAX_CLOSING_TIME = 2000;
const BACKGROUND_INTERVAL = 60_000;
const MAX_ANSWER_TIME = 1000;
const MAX_SPLIT_TIME = 50;
const ENTER = "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h\x1b[?2004h";
const LEAVE = "\x1b[?2004l\x1b[?1006l\x1b[?1000l\x1b[?7h\x1b[?25h\x1b[?1049l";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];

/**
 * Runs the TUI until it's closed, then ends the process. It rejects only when there's no terminal to run in.
 *
 * @param {object} [options]
 * @param {string} [options.folder] The folder whose repository to show first.
 * @param {string | null} [options.command] The shell command a started issue's tab runs, `<issueId>` standing for its
 *   ID, instead of the repository's startCommand setting.
 * @param {Adapter | null} [options.adapter]
 * @returns {Promise<never>}
 */
export async function runTui({ folder = process.cwd(), command = null, adapter = null } = {}) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("the TUI needs a terminal for its input and output");
  setHost(nodeHost);

  const noColor = Boolean(process.env.NO_COLOR);
  let restored = false;
  let leaving = false;

  function restoreTerminal() {
    if (restored) return;
    restored = true;
    try {
      stdin.setRawMode(false);
    } catch {
      // The terminal is already gone.
    }
    stdin.pause();
    stdout.write(LEAVE);
  }

  function leave(code) {
    if (leaving) return;
    leaving = true;
    restoreTerminal();
    setTimeout(() => process.exit(code), MAX_CLOSING_TIME);
    panel.close().finally(() => process.exit(code));
  }

  // An action under way, such as making a worktree, would be left half done if the process ended now.
  async function quit() {
    const unfinished = panel.unfinishedAction();
    restoreTerminal();
    if (unfinished) console.log(`${unfinished} The TUI closes when that's done. Press Ctrl+C to stop it.`);
    await panel.actionsFinished();
    leave(0);
  }

  function crash(error) {
    restoreTerminal();
    console.error(error);
    leave(1);
  }

  const panel = createPanel({
    tracker,
    adapter,
    agents: claudeAgents(),
    folder,
    command,
    noColor,
    draw: (lines) => {
      if (restored) return;
      stdout.write(`\x1b[?2026h\x1b[H${lines.map((line) => `\x1b[K${line}`).join("\r\n")}\x1b[?2026l`);
    },
    quit,
  });
  const resize = () => panel.resize({ columns: stdout.columns, rows: stdout.rows });

  let answersBackground = true;
  let answerDueBy = 0;
  let escapeTimer;
  const input = inputReader({ expectsAnswer: () => Date.now() < answerDueBy });

  // Asked again while the TUI runs, since the terminal's theme can change, unless the last question went unanswered.
  function askForBackground() {
    if (noColor || restored || !answersBackground) return;
    answersBackground = false;
    answerDueBy = Date.now() + MAX_ANSWER_TIME;
    stdout.write(BACKGROUND_QUERY);
  }

  function handle({ key, mouse, background }) {
    if (background !== undefined) {
      answersBackground = true;
      answerDueBy = 0;
      panel.setBackground(background);
    } else if (mouse) panel.click(mouse.row);
    else panel.press(key);
  }

  process.on("exit", restoreTerminal);
  process.on("uncaughtException", crash);
  for (const signal of SIGNALS) process.on(signal, () => leave(0));
  for (const stream of [stdin, stdout]) stream.on("error", () => leave(1));

  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdout.write(ENTER);
  stdout.on("resize", resize);
  stdin.on("data", (chunk) => {
    clearTimeout(escapeTimer);
    input.read(chunk).forEach(handle);
    escapeTimer = setTimeout(() => input.releaseEscape().forEach(handle), MAX_SPLIT_TIME);
  });

  async function keepUpToDate() {
    await panel.tick().catch(() => {});
    setTimeout(keepUpToDate, TICK_INTERVAL);
  }

  resize();
  askForBackground();
  setInterval(askForBackground, BACKGROUND_INTERVAL);
  panel.start().then(() => setTimeout(keepUpToDate, TICK_INTERVAL), crash);
  return new Promise(() => {});
}
