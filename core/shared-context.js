// The context the issues tools share through ~/.config/issues, whose format this module alone defines: a client
// that bundles core/ publishes through it in-process, and the issues CLI runs it for every other client, which reads
// and touches these files only through `issues`. The folder holds three of them:
// - scope/<key>.json, keyed by the repository's main checkout: the issues a client lists for the repository,
//   { source, repo, tracker, team, scope: { id, kind, label, project: { name, url }, milestone: { name } } },
//   id being the scope's ID for `issues list`;
// - open.json, the issue a client has open: { source, root, id, title, link }, root being the checkout it shows, or
//   null while it shows its list;
// - changed, the stamp clients watch for issues changed outside them.
// source names the publisher, and is left out when the publisher names none. It uses only the host's commands and
// text files.
import { exec, readTextFile, writeTextFile } from "./host.js";
import { configFolder } from "./config-folder.js";
import { fileKey } from "./file-key.js";
import { findScope } from "./trackers/linear.js";
/** @import { Issue, Tracker } from "./trackers/index.js" */

export const changedStampPath = () => `${configFolder()}/changed`;
const scopeFolder = () => `${configFolder()}/scope`;
const scopePath = (/** @type {string} */ repo) => `${scopeFolder()}/${fileKey(repo)}.json`;
const openIssuePath = () => `${configFolder()}/open.json`;

/** @param {string | undefined} source */
const naming = (source) => (source ? { source } : {});

/** @param {Tracker} tracker @param {string} [scopeId] */
function describe(tracker, scopeId) {
  const { scope, project, milestone } = findScope(tracker.scopes, scopeId) ?? { scope: tracker.scopes[0] };
  const prefix = scope.id.match(/^(view|epic):/)?.[1];
  const kind = milestone ? "milestone" : project ? "project" : (prefix ?? scope.id);
  return {
    id: scope.id,
    kind,
    label: scope.label,
    project: project ? { name: project.label, url: project.url } : null,
    milestone: milestone ? { name: milestone.label } : null,
  };
}

/** @param {string} path */
async function readJson(path) {
  try {
    return JSON.parse((await readTextFile(path)) ?? "null");
  } catch {
    return null;
  }
}

// Writes only a scope that changed. Repositories whose tracker has a single list publish nothing, and get false.
/** @param {string} repo @param {Tracker | null | undefined} tracker @param {string} [scopeId] @param {string} [source] */
export async function publishScope(repo, tracker, scopeId, source) {
  if (!tracker?.scopes) return false;
  const text = JSON.stringify(
    {
      ...naming(source),
      repo,
      tracker: tracker.kind,
      team: tracker.team ?? null,
      scope: describe(tracker, scopeId),
    },
    null,
    2,
  );
  const path = scopePath(repo),
    previous = await readTextFile(path).catch(/** @returns {string | null} */ () => null);
  if (previous === text) return true;
  await exec("mkdir", ["-p", scopeFolder()]);
  await writeTextFile(path, text, previous);
  return true;
}

/** @type {string | undefined} */
let publishedOpenIssue;

// Publishes the issue a client shows, or a null root when it shows its list. Writes only an issue that changed.
/** @param {string | null} root @param {Issue | null} issue @param {string} [source] */
export async function publishOpenIssue(root, issue, source) {
  const text = JSON.stringify(
    root && issue
      ? { ...naming(source), root, id: issue.id, title: issue.title, link: issue.url ?? null }
      : { ...naming(source), root: null },
  );
  if (text === publishedOpenIssue) return;
  publishedOpenIssue = text;
  const path = openIssuePath();
  try {
    const previous = await readTextFile(path).catch(/** @returns {string | null} */ () => null);
    if (previous === text) return;
    await exec("mkdir", ["-p", configFolder()]);
    await writeTextFile(path, text, previous);
  } catch (e) {
    if (publishedOpenIssue === text) publishedOpenIssue = undefined;
    throw e;
  }
}

// Publishes as publishOpenIssue does, even when this process published the same thing last, for a client whose
// person came back to it after another client may have published over it.
/** @param {string | null} root @param {Issue | null} issue @param {string} [source] */
export function republishOpenIssue(root, issue, source) {
  publishedOpenIssue = undefined;
  return publishOpenIssue(root, issue, source);
}

// The scope published for the repository, keyed by its main checkout, and the open issue, whatever checkout it's
// in; each null when none is published.
/** @param {string} repo */
export async function readSharedContext(repo) {
  const [scope, open] = await Promise.all([readJson(scopePath(repo)), readJson(openIssuePath())]);
  return {
    scope: scope?.repo === repo && scope.scope ? scope : null,
    open: open && typeof open === "object" ? open : null,
  };
}

// Tells every client watching the folder that an issue changed outside it.
export async function touchChangedStamp() {
  await exec("mkdir", ["-p", configFolder()]);
  await exec("touch", [changedStampPath()]);
}
