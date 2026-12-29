// `issues config`: shows and changes the repository's entry in issues.json, or its top level with --all, through the
// same save functions clients use (core/trackers/setting.js), so all validate and write the file the same way.
// A save that setting.js refuses throws a ConfigRefusal, having changed nothing; arguments the command doesn't take
// throw a ConfigUsageError.
import { mainCheckout } from "../core/repository.js";
import { SetupProblem } from "../core/trackers/problems.js";
import {
  abbreviateHome,
  APPROVAL_QUESTION_KEYS,
  approvalSources,
  DEFAULT_START_COMMAND,
  DEFAULT_WORKTREE_FOLDER,
  expandHome,
  linearViews,
  ownApproval,
  removeView,
  saveApprovalSettings,
  saveRepositorySettings,
  saveTopLevelSettings,
  saveTrackerChoice,
  saveView,
  topLevelSettings,
  trackerSetting,
} from "../core/trackers/setting.js";

export class ConfigRefusal extends Error {}
export class ConfigUsageError extends Error {}

const BOOLEAN_KEYS = ["waitForChecks", "pushAfterMerge"];
const ENTRY_ONLY_KEYS = ["worktreeSetup"];
const CHANGEABLE_KEYS = [...APPROVAL_QUESTION_KEYS, "worktreeSetup", "worktreeFolder", "startCommand"];

async function refusingSaves(save) {
  try {
    return await save();
  } catch (error) {
    throw error instanceof SetupProblem ? new ConfigRefusal(error.message) : error;
  }
}

// true and false become booleans; any other text is passed on for setting.js to refuse.
const parsedValue = (key, value) => {
  if (BOOLEAN_KEYS.includes(key) && ["true", "false"].includes(value)) return value === "true";
  if (key === "worktreeFolder") return abbreviateHome(expandHome(value));
  return value;
};

// Splits --all off the arguments, refusing any other option.
function scopeOptions(command, args) {
  const all = args.includes("--all");
  const rest = args.filter((arg) => arg !== "--all");
  const unknown = rest.find((arg) => arg.startsWith("--"));
  if (unknown) throw new ConfigUsageError(`config ${command}: unexpected ${unknown}`);
  return { all, rest };
}

function checkKey(command, key, all) {
  if (!CHANGEABLE_KEYS.includes(key))
    throw new ConfigUsageError(`config ${command} needs one of ${CHANGEABLE_KEYS.join(", ")}`);
  if (all && ENTRY_ONLY_KEYS.includes(key))
    throw new ConfigUsageError(`config ${command}: ${key} is set for one repository, so it takes no --all`);
}

// Saves `value`, null to remove it, as `key` in the repository's entry or, with `all`, the top level. The approval
// settings are saved together, so a retired merge or complete there is replaced by what it means.
async function saveSetting(project, key, value, all) {
  const main = await mainCheckout(project.root, project.on);
  if (APPROVAL_QUESTION_KEYS.includes(key)) {
    if (all) return saveTopLevelSettings({ ...ownApproval(await topLevelSettings()), [key]: value });
    return saveApprovalSettings(main, { ...ownApproval(await trackerSetting(project)), [key]: value });
  }
  if (all) return saveTopLevelSettings({ [key]: value });
  return saveRepositorySettings(main, { [key]: value });
}

const placeName = (all) => (all ? "every repository" : "this repository");

async function set(project, args) {
  const { all, rest } = scopeOptions("set", args);
  const [key, value, ...extra] = rest;
  if (value === undefined || extra.length) throw new ConfigUsageError("config set needs a key and a value");
  checkKey("set", key, all);
  await refusingSaves(() => saveSetting(project, key, parsedValue(key, value), all));
  return `Set ${key} to ${value} for ${placeName(all)}`;
}

async function clear(project, args) {
  const { all, rest } = scopeOptions("clear", args);
  const [key, ...extra] = rest;
  if (!key || extra.length) throw new ConfigUsageError("config clear needs a key");
  checkKey("clear", key, all);
  await refusingSaves(() => saveSetting(project, key, null, all));
  return `Cleared ${key} for ${placeName(all)}`;
}

const TRACKER_ARGUMENTS = {
  linear: ([team, ...extra]) => (team && !extra.length ? { team } : null),
  github: ([repo, ...extra]) => (!extra.length ? { repo: repo ?? null } : null),
  beads: (extra) => (!extra.length ? {} : null),
};

async function tracker(project, [kind, ...args]) {
  const choice = TRACKER_ARGUMENTS[kind]?.(args);
  if (!choice) throw new ConfigUsageError("config tracker needs linear <team>, github [<owner/name>] or beads");
  const main = await mainCheckout(project.root, project.on);
  await refusingSaves(() => saveTrackerChoice(main, { tracker: kind, ...choice }));
  const detail = choice.team ?? choice.repo;
  return `Set this repository's tracker to ${kind}${detail ? ` ${detail}` : ""}`;
}

async function views(project, args) {
  if (args.some((arg) => arg !== "--json")) throw new ConfigUsageError("config views takes only --json");
  const saved = await refusingSaves(async () => linearViews(await trackerSetting(project)));
  if (args.includes("--json")) return JSON.stringify(saved);
  return Object.entries(saved)
    .map(([name, url]) => `${name}\t${url}`)
    .join("\n");
}

async function view(project, [action, ...args]) {
  const main = await mainCheckout(project.root, project.on);
  if (action === "add" && args.length === 2) {
    const [name, url] = args;
    await refusingSaves(() => saveView(main, name, url));
    return `Saved the view ${name.trim()}`;
  }
  if (action === "remove" && args.length === 1) {
    await refusingSaves(() => removeView(main, args[0]));
    return `Removed the view ${args[0]}`;
  }
  throw new ConfigUsageError("config view needs add <name> <url> or remove <name>");
}

const sourced = (entryValue, topLevelValue, defaultValue) => {
  if (entryValue != null) return { value: entryValue, source: "entry" };
  if (topLevelValue != null) return { value: topLevelValue, source: "top level" };
  return { value: defaultValue, source: "default" };
};

// Each setting the repository has, as { value, source }, source being where it comes from: its entry, issues.json's
// top level or the default.
async function shownSettings(project) {
  const [entry, topLevel, approvals] = await Promise.all([
    trackerSetting(project),
    topLevelSettings(),
    approvalSources(project),
  ]);
  const defaults = {
    approval: "ask",
    onApproval: approvals.defaultOnApproval,
    waitForChecks: false,
    pushAfterMerge: false,
  };
  const textOrNull = (value) => value?.trim() || null;
  return {
    tracker: sourced(entry?.tracker, null, null),
    team: sourced(entry?.team, null, null),
    repo: sourced(entry?.repo, null, null),
    ...Object.fromEntries(
      APPROVAL_QUESTION_KEYS.map((key) => [key, sourced(approvals.entry[key], approvals.topLevel[key], defaults[key])]),
    ),
    worktreeSetup: sourced(textOrNull(entry?.worktreeSetup), null, null),
    worktreeFolder: sourced(
      textOrNull(entry?.worktreeFolder),
      textOrNull(topLevel.worktreeFolder),
      DEFAULT_WORKTREE_FOLDER,
    ),
    startCommand: sourced(textOrNull(entry?.startCommand), textOrNull(topLevel.startCommand), DEFAULT_START_COMMAND),
    views: sourced(entry?.views, null, null),
  };
}

function settingsText(repository, settings) {
  const { views: shownViews, ...rest } = settings;
  const lines = Object.entries(rest)
    .filter(([key, { value }]) => value != null || !["team", "repo"].includes(key))
    .map(([key, { value, source }]) => `${key}: ${value ?? "none"} (${source})`);
  const viewLines = Object.entries(shownViews.value ?? {}).map(([name, url]) => `  ${name}: ${url}`);
  if (settings.tracker.value === "linear") lines.push(viewLines.length ? "views:" : "views: none", ...viewLines);
  return [`repository: ${repository}`, ...lines].join("\n");
}

async function show(project, args) {
  if (args.some((arg) => arg !== "--json")) throw new ConfigUsageError("config show takes only --json");
  const repository = abbreviateHome(await mainCheckout(project.root, project.on));
  const settings = await refusingSaves(() => shownSettings(project));
  return args.includes("--json") ? JSON.stringify({ repository, settings }) : settingsText(repository, settings);
}

const SUBCOMMANDS = { show, tracker, set, clear, views, view };

// Runs `issues config <args>` for `project`, returning what it prints.
export function config(project, args) {
  const [subcommand, ...rest] = !args.length || args[0].startsWith("-") ? ["show", ...args] : args;
  const run = SUBCOMMANDS[subcommand];
  if (!run)
    throw new ConfigUsageError(`config has no command ${subcommand}; it has ${Object.keys(SUBCOMMANDS).join(", ")}`);
  return run(project, rest);
}
