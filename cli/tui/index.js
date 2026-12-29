// `issues tui`: the issues panel, which lists a repository's issues, shows one, sets its status, priority or labels, edits its
// title and description, cleans up a finished one's worktree and sets up a tracker. It takes over the terminal it runs
// in, hands it to the person's editor while they edit, and ends the process when it closes. panel.js holds its state,
// keys and clicks, and view.js draws it.
//
// A terminal app's wrapper starts it with runTui and an adapter, through which it opens tabs and follows the focused
// terminal. Without one, it stays on the repository it started in and doesn't offer what needs tabs.
import { setTimeout as delay } from "node:timers/promises";
import { setHost } from "../../core/host.js";
import { nodeHost } from "../node-host.js";
import { claudeAgents } from "./agents.js";
import { createEditor } from "./editor.js";
import { startInForeground } from "./foreground.js";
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
const ANSWER_CHECK_INTERVAL = 20;
const ENTER = "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h\x1b[?2004h";
const LEAVE = "\x1b[?2004l\x1b[?1006l\x1b[?1000l\x1b[?7h\x1b[?25h\x1b[?1049l";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
// Sent to every program in the terminal by keys such as Ctrl+C.
const KEY_SIGNALS = new Set(["SIGINT", "SIGQUIT"]);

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
  let foreground = null;

  function takeTerminal() {
    input = newInputReader();
    stdin.setRawMode(true);
    stdin.resume();
    stdout.write(ENTER);
    resize();
  }

  function releaseTerminal() {
    clearTimeout(escapeTimer);
    try {
      stdin.setRawMode(false);
    } catch {
      // The terminal is already gone.
    }
    stdin.pause();
    stdout.write(LEAVE);
  }

  function restoreTerminal() {
    if (restored) return;
    restored = true;
    releaseTerminal();
  }

  // Hands the terminal to a program until it ends. An answer to BACKGROUND_QUERY still on its way would reach the
  // program as typed text, so it's waited for.
  async function runInTerminal(command, args, env) {
    while (Date.now() < answerDueBy) await delay(ANSWER_CHECK_INTERVAL);
    if (restored) throw new Error("The TUI was closed");
    releaseTerminal();
    try {
      foreground = startInForeground(command, args, env);
      const result = await foreground.ended;
      if (leaving) throw new Error("The TUI was closed");
      return result;
    } finally {
      foreground = null;
      if (!leaving) takeTerminal();
    }
  }

  async function leave(code, error = null) {
    if (leaving) return;
    leaving = true;
    setTimeout(() => process.exit(code), MAX_CLOSING_TIME);
    if (foreground) {
      await foreground.stop();
      await panel.actionsFinished();
    }
    restoreTerminal();
    if (error) console.error(error);
    panel.close().finally(() => process.exit(code));
  }

  function sayWhereTextIsKept() {
    for (const path of editor.keptFiles()) console.log(`Text that wasn't saved to its issue is kept in ${path}`);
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
    if (leaving) console.error(error);
    else leave(1, error);
  }

  const editor = createEditor({ runInTerminal });

  const panel = createPanel({
    tracker,
    adapter,
    agents: claudeAgents(),
    editor,
    folder,
    command,
    noColor,
    draw: (lines) => {
      if (restored || leaving || foreground) return;
      stdout.write(`\x1b[?2026h\x1b[H${lines.map((line) => `\x1b[K${line}`).join("\r\n")}\x1b[?2026l`);
    },
    quit,
  });
  const resize = () => panel.resize({ columns: stdout.columns, rows: stdout.rows });

  let answersBackground = true;
  let answerDueBy = 0;
  let escapeTimer;
  const newInputReader = () => inputReader({ expectsAnswer: () => Date.now() < answerDueBy });
  let input;

  // Asked again while the TUI runs, since the terminal's theme can change, unless the last question went unanswered.
  function askForBackground() {
    if (noColor || restored || foreground || !answersBackground) return;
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

  process.on("exit", () => {
    restoreTerminal();
    sayWhereTextIsKept();
  });
  process.on("uncaughtException", crash);
  for (const signal of SIGNALS) {
    process.on(signal, () => {
      if (!foreground || !KEY_SIGNALS.has(signal)) leave(0);
    });
  }
  for (const stream of [stdin, stdout]) stream.on("error", () => leave(1));

  stdin.setEncoding("utf8");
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

  takeTerminal();
  askForBackground();
  setInterval(askForBackground, BACKGROUND_INTERVAL);
  panel.start().then(() => setTimeout(keepUpToDate, TICK_INTERVAL), crash);
  return new Promise(() => {});
}
