// Each repository's choice of tracker, in ~/.config/issues/issues.json, which `issues config` and clients write. Repositories
// are keyed by their main checkout's path, ~ for the home folder, so worktrees share their repository's choice:
// { "approval": "auto",                                             what every repository without its own uses
//   "repos": {
//     "~/Code/web":      { "tracker": "linear", "team": "WEB",      a Linear team, with saved views as extra lists
//                          "views": { "<name>": "https://linear.app/…/view/…" } },
//     "~/Code/app":      { "tracker": "github", "repo": "owner/name",   its GitHub issues; repo defaults to origin's
//                          "onApproval": "pull-request", "waitForChecks": true,
//                          "worktreeSetup": "npm install" },
//     "~/Code/notes":    { "tracker": "beads" } } }                   the Beads database in its .beads folder
// approval, onApproval, waitForChecks and pushAfterMerge are optional at the top level and in any entry, an entry's
// winning, and are checked the same way in either; worktreeSetup is optional in any entry. approval is whether a
// session asks the person to approve its work, ask or auto, ask
// without it; onApproval is how the branch then reaches main, merge (locally) or pull-request, a pull request
// without it when origin is on GitHub, else merge; waitForChecks, true or false, false without it, is whether a
// session with a pull request stays until its checks pass; pushAfterMerge, true or false, false without it, is
// whether a local merge then pushes main to its upstream remote (merge.js). The retired merge and complete still
// apply where a place sets none of these: merge auto means approval auto and onApproval merge, review means ask and
// merge, and pull-request means onApproval pull-request; complete pull-request-passing means waitForChecks true, and
// its other values false. Saving any of approval, onApproval and waitForChecks removes merge and complete there;
// approvalSettings resolves them all.
// worktreeSetup is a shell command `issues
// worktree` runs in each new checkout (cli/worktree.js). worktreeFolder, optional at the top level and in any entry,
// an entry's winning, is the folder `issues worktree` puts new checkouts under, ~ for the home folder;
// worktreeFolder resolves it, ~/.local/share/issues/worktrees without either. startCommand, optional in the same
// places, is the shell command that starts work on an issue in a new tab (cli/tui/), <issueId> standing for the
// issue's ID; startCommand resolves it, Claude's /issues:work without either.
// Keys it doesn't know, such as the retired workModel, workEffort and workPrompt, are ignored and kept when an entry
// is saved. That includes settings a client keeps in its own file, which it moves out of this one with heldSettings
// and removeSettings.
// The file holds no secrets, so it can be shared between machines; Linear's API key stays in linear.json.
// Without an entry, a repository uses Linear. Only this computer's repositories have entries. A client writes an
// entry with saveSetupChoices, changes an entry's tracker with saveTrackerChoice, its approval settings and
// pushAfterMerge with saveApprovalSettings, and its worktreeSetup with saveRepositorySettings, and changes the top
// level with saveTopLevelSettings. `issues config` (cli/config.js) saves through the same functions, and adds and
// removes views with saveView and removeView.
import { exec, home, readTextFile, writeTextFile } from "../host.js";
import { configFolder } from "../config-folder.js";
import { mainCheckout } from "../repository.js";
import { cachedLookup, forgetLookups } from "../lookups.js";
import { githubRepository } from "./github.js";
import { badApprovalSetting, badSetting, settingsUnreadable } from "./problems.js";

/**
 * @typedef {object} Setting
 * @property {string} [tracker]
 * @property {string} [team]
 * @property {Record<string, string>} [views]
 * @property {string} [repo]
 * @property {string} [approval]
 * @property {string} [onApproval]
 * @property {boolean} [waitForChecks]
 * @property {boolean} [pushAfterMerge]
 * @property {string} [worktreeSetup]
 * @property {string} [worktreeFolder]
 * @property {string} [startCommand]
 * @property {string} [merge]
 * @property {string} [complete]
 */

/**
 * @typedef {object} Settings
 * @property {string} [approval]
 * @property {string} [onApproval]
 * @property {boolean} [waitForChecks]
 * @property {boolean} [pushAfterMerge]
 * @property {string} [worktreeFolder]
 * @property {string} [startCommand]
 * @property {string} [merge]
 * @property {string} [complete]
 * @property {Record<string, Setting>} [repos]
 */

/**
 * @typedef {{ worktreeSetup?: string | null, worktreeFolder?: string | null, startCommand?: string | null }} RepositoryChanges
 * @import { Project } from "./index.js"
 */

export const settingsPath = () => `${configFolder()}/issues.json`;
const TRACKERS = ["linear", "github", "beads"];
export const APPROVALS = ["ask", "auto"];
export const DEFAULT_APPROVAL = "ask";
export const ON_APPROVALS = ["merge", "pull-request"];
export const DEFAULT_WAIT_FOR_CHECKS = false;
export const DEFAULT_PUSH_AFTER_MERGE = false;
const RETIRED_MERGES = ["auto", "review", "pull-request"];
const RETIRED_COMPLETES = ["merged", "pull-request-open", "pull-request-passing"];
export const DEFAULT_WORKTREE_FOLDER = "~/.local/share/issues/worktrees";
export const DEFAULT_START_COMMAND = 'claude "/issues:work <issueId>"';
/**
 * @param {string} path
 */
export const expandHome = (path) => (path.startsWith("~/") ? `${home()}${path.slice(1)}` : path);
/**
 * @param {string} path
 */
export const abbreviateHome = (path) => (path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);

/**
 * @param {string} text
 * @returns {Settings}
 */
function parseSettings(text) {
  try {
    return JSON.parse(text);
  } catch (/** @type {any} */ e) {
    throw settingsUnreadable(`issues.json isn't valid JSON: ${e.message ?? e}`);
  }
}

const cachedSettings = cachedLookup();

/** @param {string} path @returns {Promise<string | null>} */
const readTextOrNull = (path) => readTextFile(path).catch(/** @returns {string} */ () => null);

/**
 * @param {string} command
 * @param {string[]} args
 */
async function run(command, args) {
  const result = await exec(command, args);
  if (result.code !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr.trim()}`);
}

// The settings file's text, or null when it doesn't exist.
const readSettingsText = () => readTextOrNull(settingsPath());

/**
 * @param {string} text
 * @param {string | null} previous
 */
async function writeSettingsText(text, previous) {
  await run("mkdir", ["-p", configFolder()]);
  await writeTextFile(settingsPath(), text, previous);
}

const readSettings = () =>
  cachedSettings("issues.json", async () => {
    const text = await readSettingsText();
    return text === null ? null : parseSettings(text);
  });

/**
 * @param {Setting | Settings} settings
 * @param {string} where
 */
function checkApproval(
  { approval, onApproval, waitForChecks, pushAfterMerge, merge, complete } = /** @type {Record<string, any>} */ ({}),
  where,
) {
  if (approval != null && !APPROVALS.includes(approval))
    throw badApprovalSetting(`${where} needs an approval of ${APPROVALS.join(", ")}`);
  if (onApproval != null && !ON_APPROVALS.includes(onApproval))
    throw badApprovalSetting(`${where} needs an onApproval of ${ON_APPROVALS.join(", ")}`);
  if (waitForChecks != null && typeof waitForChecks !== "boolean")
    throw badApprovalSetting(`${where} needs a waitForChecks of true or false`);
  if (pushAfterMerge != null && typeof pushAfterMerge !== "boolean")
    throw badApprovalSetting(`${where} needs a pushAfterMerge of true or false`);
  if (merge != null && !RETIRED_MERGES.includes(merge))
    throw badApprovalSetting(`${where} needs a merge of ${RETIRED_MERGES.join(", ")}`);
  if (complete != null && !RETIRED_COMPLETES.includes(complete))
    throw badApprovalSetting(`${where} needs a complete of ${RETIRED_COMPLETES.join(", ")}`);
}

// The settings both the top level and an entry take, checked the same way in either.
/**
 * @param {Setting | Settings | null | undefined} settings
 * @param {string} where
 */
function checkSharedSettings(settings, where) {
  if (settings?.worktreeFolder != null && typeof settings.worktreeFolder !== "string")
    throw badSetting(`${where} has a worktreeFolder that isn't text`);
  if (settings?.startCommand != null && typeof settings.startCommand !== "string")
    throw badSetting(`${where} has a startCommand that isn't text`);
  checkApproval(settings ?? {}, where);
}

/**
 * @param {Settings | null} settings
 */
const checkTopLevel = (settings) => checkSharedSettings(settings, "issues.json");

/**
 * @returns {Promise<Settings | null>}
 */
const readCheckedSettings = async () => {
  const settings = await readSettings();
  checkTopLevel(settings);
  return settings;
};

// issues.json's top level, which applies to every repository without its own value, or {} without the file.
export const topLevelSettings = async () => (await readCheckedSettings()) ?? {};

// The repository's entry, or null when it has none.
/**
 * @param {Project} project
 * @returns {Promise<Setting | null>}
 */
export async function trackerSetting({ root, on }) {
  if (on != null) return null;
  const settings = await readCheckedSettings();
  if (settings === null) return null;
  const main = await mainCheckout(root, on);
  const [key, setting] = Object.entries(settings?.repos ?? {}).find(([path]) => expandHome(path) === main) ?? [];
  if (!setting) return null;
  if (!TRACKERS.includes(setting.tracker))
    throw badSetting(`issues.json's ${key} needs a tracker: ${TRACKERS.join(", ")}`);
  if (setting.tracker === "linear" && !setting.team)
    throw badSetting(`issues.json's ${key} needs the Linear team's key`);
  checkSharedSettings(setting, `issues.json's ${key}`);
  if (setting.worktreeSetup != null && typeof setting.worktreeSetup !== "string")
    throw badSetting(`issues.json's ${key} has a worktreeSetup that isn't text`);
  return setting;
}

/**
 * @param {string} main
 */
const hasGitHubOrigin = (main) =>
  Promise.resolve(githubRepository(main, {})).then(
    () => true,
    () => false,
  );

/** @type {Record<string, { approval?: string, onApproval?: string }>} */
const RETIRED_MERGE_MEANINGS = {
  auto: { approval: "auto", onApproval: "merge" },
  review: { approval: "ask", onApproval: "merge" },
  "pull-request": { onApproval: "pull-request" },
};

// The approval, onApproval and waitForChecks that `source`, an entry or the top level, sets itself, each null
// where unset: its own key, else what its retired merge or complete means.
/**
 * @param {Setting | Settings | null | undefined} source
 */
export function ownApproval(source) {
  const retired = RETIRED_MERGE_MEANINGS[source?.merge] ?? {};
  const retiredWait = source?.complete != null ? source.complete === "pull-request-passing" : null;
  return {
    approval: source?.approval ?? retired.approval ?? null,
    onApproval: source?.onApproval ?? retired.onApproval ?? null,
    waitForChecks: source?.waitForChecks ?? retiredWait,
    pushAfterMerge: source?.pushAfterMerge ?? null,
  };
}

// The repository's approval settings: approval, whether a session asks the person first ("ask")
// or goes straight on ("auto"); onApproval, how the branch reaches main once approved ("merge" locally or
// "pull-request"); and waitForChecks, whether a session with a pull request stays until its checks pass. Each is
// the entry's, else the top level's, else its default, where each place's retired merge and complete stand in for
// keys it doesn't set.
/**
 * @param {Project} project
 */
export async function approvalSettings(project) {
  const setting = await trackerSetting(project);
  return resolveApprovalSettings(await mainCheckout(project.root, project.on), setting, await topLevelSettings());
}

// approvalSettings for the repository whose main checkout is `main`, from `setting`, its entry or null, and
// `topLevel`, issues.json's top level or null.
/**
 * @param {string} main
 * @param {Setting | null} setting
 * @param {Settings | null} [topLevel]
 */
export async function resolveApprovalSettings(main, setting, topLevel = null) {
  const entry = ownApproval(setting),
    top = ownApproval(topLevel);
  return {
    approval: entry.approval ?? top.approval ?? DEFAULT_APPROVAL,
    onApproval: entry.onApproval ?? top.onApproval ?? (await defaultOnApproval(main)),
    waitForChecks: entry.waitForChecks ?? top.waitForChecks ?? DEFAULT_WAIT_FOR_CHECKS,
    pushAfterMerge: entry.pushAfterMerge ?? top.pushAfterMerge ?? DEFAULT_PUSH_AFTER_MERGE,
  };
}

/**
 * @param {string} main
 */
const defaultOnApproval = async (main) => ((await hasGitHubOrigin(main)) ? "pull-request" : "merge");

export const APPROVAL_KEYS = ["approval", "onApproval", "waitForChecks"];
const RETIRED_APPROVAL_KEYS = ["merge", "complete"];
// The approval settings and pushAfterMerge, which are saved together.
export const APPROVAL_QUESTION_KEYS = [...APPROVAL_KEYS, "pushAfterMerge"];

// Where the repository's approval, onApproval, waitForChecks and pushAfterMerge come from: { entry, topLevel,
// defaultOnApproval }, the entry's and the top level's own values (ownApproval), null where unset, and the
// onApproval that applies without either.
/**
 * @param {Project} project
 */
export async function approvalSources(project) {
  const setting = await trackerSetting(project),
    settings = await topLevelSettings();
  const main = await mainCheckout(project.root, project.on);
  return {
    entry: ownApproval(setting),
    topLevel: ownApproval(settings),
    defaultOnApproval: await defaultOnApproval(main),
  };
}

// The folder `issues worktree` puts new worktrees under (cli/worktree.js), with ~ expanded: the entry's
// worktreeFolder, else the top level's, else ~/.local/share/issues/worktrees.
/**
 * @param {Project} project
 */
export async function worktreeFolder(project) {
  const setting = await trackerSetting(project),
    settings = await topLevelSettings();
  return expandHome(setting?.worktreeFolder?.trim() || settings.worktreeFolder?.trim() || DEFAULT_WORKTREE_FOLDER);
}

// The command that starts work on an issue in a new tab: the entry's startCommand, else the top level's, else the
// default.
/**
 * @param {Project} project
 */
export async function startCommand(project) {
  const setting = await trackerSetting(project),
    settings = await topLevelSettings();
  return setting?.startCommand?.trim() || settings.startCommand?.trim() || DEFAULT_START_COMMAND;
}

// The repository's name without its owner: the GitHub repository's for GitHub, else the main checkout's folder's.
/**
 * @param {string} main
 * @param {Setting | null} setting
 */
export async function repositoryName(main, setting) {
  if (setting?.tracker === "github") return (await githubRepository(main, setting)).split("/").pop();
  return main.split("/").pop();
}

const SETUP_KEYS = ["tracker", "team", "repo", ...APPROVAL_QUESTION_KEYS, ...RETIRED_APPROVAL_KEYS];

// Writes `change(entry)` as the entry of the repository whose main checkout is `main`, in the place of any entry
// it has under either spelling of its path, and keeps every other repository's entry. `entry` is null without one.
/**
 * @param {string} main
 * @param {(entry: Setting | null) => Record<string, unknown>} change
 */
async function changeEntry(main, change) {
  const previous = await readSettingsText();
  const settings = previous === null ? {} : parseSettings(previous);
  const entries = Object.entries(settings.repos ?? {}),
    key = abbreviateHome(main);
  const existing = entries.findIndex(([path]) => expandHome(path) === main);
  const changed = change(existing === -1 ? null : entries[existing][1]);
  const others = entries.filter(([path]) => expandHome(path) !== main);
  others.splice(existing === -1 ? others.length : existing, 0, [key, changed]);
  const text = `${JSON.stringify({ ...settings, repos: Object.fromEntries(others) }, null, 2)}\n`;
  await writeSettingsText(text, previous);
  forgetLookups();
}

// Makes `setting`, a tracker with its team or repo and its approval settings (approval, onApproval, waitForChecks
// for a pull request and pushAfterMerge for a merge), the choices of the repository whose main checkout is `main`.
// It replaces those keys and the retired merge and complete in the repository's entry but keeps its other keys.
/**
 * @param {string} main
 * @param {Setting} setting
 */
export async function saveSetupChoices(main, setting) {
  checkApproval(setting, "This repository");
  await changeEntry(main, (entry) => {
    const kept = Object.fromEntries(Object.entries(entry ?? {}).filter(([name]) => !SETUP_KEYS.includes(name)));
    return { ...setting, ...kept };
  });
}

const TRACKER_KEYS = ["tracker", "team", "repo"];

// Makes `tracker` the issue source of the repository whose main checkout is `main`: Linear with its `team`, GitHub
// Issues with an optional `repo`, or Beads. It replaces only those three keys, so a key the new tracker doesn't
// take, such as Linear's team when switching to Beads, goes, and keeps the entry's other keys.
/**
 * @param {string} main
 * @param {{ tracker: string, team?: string | null, repo?: string | null }} choice
 */
export async function saveTrackerChoice(main, { tracker, team = null, repo = null }) {
  if (!TRACKERS.includes(tracker)) throw badSetting(`tracker must be one of ${TRACKERS.join(", ")}`);
  if (tracker === "linear" && !team) throw badSetting("Linear needs a team's key");
  const chosen = { tracker, ...(tracker === "linear" && { team }), ...(tracker === "github" && repo && { repo }) };
  await changeEntry(main, (entry) => {
    const kept = Object.fromEntries(Object.entries(entry ?? {}).filter(([name]) => !TRACKER_KEYS.includes(name)));
    return { ...chosen, ...kept };
  });
}

// The entry with each of `values` set, and removed where it's null.
/**
 * @param {Setting} entry
 * @param {Record<string, unknown>} values
 * @returns {Record<string, unknown>}
 */
function withValues(entry, values) {
  const changed = /** @type {Record<string, unknown>} */ ({ ...entry, ...values });
  for (const [key, value] of Object.entries(values)) if (value == null) delete changed[key];
  return changed;
}

// Sets the approval settings of the repository whose main checkout is `main`: `approval`, `onApproval`,
// `waitForChecks` and `pushAfterMerge`, each of which null removes so the global value or its default applies. It
// also removes the retired merge and complete, which the first three replace, so pass all four. It changes only
// those keys of the repository's existing entry, and writes nothing for a value trackerSetting would refuse or a
// repository without an entry.
/**
 * @param {string} main
 * @param {{ approval?: string | null, onApproval?: string | null, waitForChecks?: boolean | null, pushAfterMerge?: boolean | null }} approvals
 */
export async function saveApprovalSettings(
  main,
  { approval = null, onApproval = null, waitForChecks = null, pushAfterMerge = null },
) {
  const values = { approval, onApproval, waitForChecks, pushAfterMerge };
  checkApproval(values, "This repository");
  await changeEntry(main, (entry) => {
    if (!entry) throw badSetting("This repository has no entry in issues.json, so choose its tracker first");
    return withValues(entry, { ...values, merge: null, complete: null });
  });
}

export const REPOSITORY_KEYS = ["worktreeSetup", "worktreeFolder", "startCommand"];

// The entry's own worktreeSetup, null where unset or blank.
/**
 * @param {Project} project
 */
export async function repositorySettings(project) {
  const setting = await trackerSetting(project);
  return { worktreeSetup: setting?.worktreeSetup?.trim() || null };
}

/**
 * @param {RepositoryChanges} changes
 */
function checkRepositoryChanges(changes) {
  for (const [key, value] of Object.entries(changes)) {
    if (!REPOSITORY_KEYS.includes(key)) throw badSetting(`${key} isn't a setting for one repository`);
    if (value != null && typeof value !== "string") throw badSetting(`${key} must be text`);
  }
}

// Sets the settings in `changes`, any of REPOSITORY_KEYS, in the existing entry of the repository whose main checkout is
// `main`. A null or blank value removes the key. It changes no other key, and writes nothing for a value
// trackerSetting would refuse or a repository without an entry.
/**
 * @param {string} main
 * @param {RepositoryChanges} changes
 */
export async function saveRepositorySettings(main, changes) {
  checkRepositoryChanges(changes);
  const cleaned = Object.fromEntries(
    Object.entries(changes).map(([key, value]) => [
      key,
      typeof value === "string" ? value.trim() || null : (value ?? null),
    ]),
  );
  await changeEntry(main, (entry) => {
    if (!entry) throw badSetting("This repository has no entry in issues.json, so choose its tracker first");
    const changed = /** @type {Record<string, unknown>} */ ({ ...entry, ...cleaned });
    for (const [key, value] of Object.entries(cleaned)) if (value == null) delete changed[key];
    return changed;
  });
}

const LINEAR_VIEW_URL = /^https:\/\/linear\.app\/[^/]+\/view\/[^/?#]+/;

// The views of `entry`, which must be a Linear repository's, for adding or removing one.
/**
 * @param {Setting | null} entry
 */
export function linearViews(entry) {
  if (!entry) throw badSetting("This repository has no entry in issues.json, so choose its tracker first");
  if (entry.tracker !== "linear")
    throw badSetting(`Saved views are Linear's, and this repository's issues are in ${entry.tracker}`);
  return entry.views ?? {};
}

// Adds the saved Linear view at `url` to the existing entry of the repository whose main checkout is `main`, under
// `name`, replacing a view with that name and renaming one with that URL. It writes nothing for a repository whose
// tracker isn't Linear or a URL that isn't a Linear view's.
/**
 * @param {string} main
 * @param {string} name
 * @param {string} url
 */
export async function saveView(main, name, url) {
  const viewName = name.trim();
  if (!viewName) throw badSetting("A view needs a name");
  if (!LINEAR_VIEW_URL.test(url))
    throw badSetting(
      "A view's URL is a https://linear.app/<workspace>/view/<view> link: open the view in Linear and copy its link from the address bar",
    );
  await changeEntry(main, (entry) => {
    const others = Object.entries(linearViews(entry)).filter(([key, value]) => key !== viewName && value !== url);
    return { ...entry, views: Object.fromEntries([...others, [viewName, url]]) };
  });
}

// Removes the saved view named `name` from the entry of the repository whose main checkout is `main`, and views
// with it when it ends up empty. It writes nothing when the entry has no view by that name.
/**
 * @param {string} main
 * @param {string} name
 */
export async function removeView(main, name) {
  await changeEntry(main, (entry) => {
    const views = linearViews(entry);
    if (!Object.hasOwn(views, name)) {
      const names = Object.keys(views);
      throw badSetting(
        `This repository has no view named ${name}; ${names.length ? `its views are ${names.join(", ")}` : "it has none"}`,
      );
    }
    const kept = Object.fromEntries(Object.entries(views).filter(([key]) => key !== name));
    return withValues(/** @type {Setting} */ (entry), { views: Object.keys(kept).length ? kept : null });
  });
}

export const TOP_LEVEL_KEYS = [...APPROVAL_QUESTION_KEYS, "worktreeFolder", "startCommand"];

// Sets the settings in `changes`, any of TOP_LEVEL_KEYS, at the top level of issues.json, creating the file if
// needed. Text is trimmed, and a null or blank value removes the key, so each repository's own value or the
// default applies. Changing any of approval, onApproval and waitForChecks also removes the retired merge and
// complete, so pass all three. It keeps repos and every other top-level key, and writes nothing for a key it
// doesn't take or a top level readCheckedSettings would refuse once changed.
/**
 * @param {Record<string, string | number | boolean | null | undefined>} changes
 */
export async function saveTopLevelSettings(changes) {
  const unknown = Object.keys(changes).find((key) => !TOP_LEVEL_KEYS.includes(key));
  if (unknown) throw badSetting(`${unknown} isn't a setting for every repository`);
  /** @type {[string, string | number | boolean | null][]} */
  const cleaned = Object.entries(changes).map(([key, value]) => [
    key,
    typeof value === "string" ? value.trim() || null : (value ?? null),
  ]);
  if (Object.keys(changes).some((key) => APPROVAL_KEYS.includes(key)))
    cleaned.push(...RETIRED_APPROVAL_KEYS.map((key) => /** @type {[string, null]} */ ([key, null])));
  const previous = await readSettingsText();
  const { repos, ...rest } = previous === null ? {} : parseSettings(previous);
  const settings = /** @type {Record<string, unknown>} */ (rest);
  for (const [key, value] of cleaned) {
    if (value == null) delete settings[key];
    else settings[key] = value;
  }
  checkTopLevel(/** @type {Settings} */ (settings));
  const text = `${JSON.stringify({ ...settings, ...(repos !== undefined && { repos }) }, null, 2)}\n`;
  await writeSettingsText(text, previous);
  forgetLookups();
}

/**
 * @param {Record<string, unknown> | undefined} source
 * @param {(key: string) => boolean} keep
 */
const keysWhere = (source, keep) => Object.fromEntries(Object.entries(source ?? {}).filter(([key]) => keep(key)));

// The keys among `topLevelKeys` that issues.json's top level sets and among `entryKeys` that each entry sets, as
// { topLevel, repos }, where repos holds only the entries that set one; null when it sets none. A client moves
// these to its own file.
/**
 * @param {string[]} topLevelKeys
 * @param {string[]} entryKeys
 * @returns {Promise<{ topLevel: Record<string, unknown>, repos: Record<string, Record<string, unknown>> } | null>}
 */
export async function heldSettings(topLevelKeys, entryKeys) {
  const text = await readSettingsText();
  if (text === null) return null;
  const settings = parseSettings(text);
  const topLevel = keysWhere(settings, (key) => topLevelKeys.includes(key));
  const repos = Object.fromEntries(
    Object.entries(settings.repos ?? {})
      .map(([path, entry]) => [path, keysWhere(entry, (key) => entryKeys.includes(key))])
      .filter(([, held]) => Object.keys(held).length > 0),
  );
  return Object.keys(topLevel).length > 0 || Object.keys(repos).length > 0 ? { topLevel, repos } : null;
}

// Removes `topLevelKeys` from issues.json's top level and `entryKeys` from every entry, keeping everything else.
/**
 * @param {string[]} topLevelKeys
 * @param {string[]} entryKeys
 */
export async function removeSettings(topLevelKeys, entryKeys) {
  const previous = await readSettingsText();
  if (previous === null) return;
  const { repos, ...rest } = parseSettings(previous);
  const kept = {
    ...keysWhere(rest, (key) => !topLevelKeys.includes(key)),
    ...(repos !== undefined && {
      repos: Object.fromEntries(
        Object.entries(repos).map(([path, entry]) => [path, keysWhere(entry, (key) => !entryKeys.includes(key))]),
      ),
    }),
  };
  await writeSettingsText(`${JSON.stringify(kept, null, 2)}\n`, previous);
}
