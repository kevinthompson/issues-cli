// Tells Claude sessions which issues the panel lists for a repository, and which issue it has open, through
// the shared context folder ~/.config/issues, which belongs to the issues tools rather than to Herdr, so any
// tool may publish the same context. Each repository's scope is a JSON file in its scope/ folder, keyed by
// the repository's main checkout, which the issues plugin's scope hook (claude-plugin/hooks/issues-scope.mjs)
// adds to the context of sessions working in it:
// { source, repo, tracker, team, scope: { id, kind, label, project: { name, url }, milestone: { name } } },
// source naming the publisher and id being the scope's ID for `issues list`.
// The open issue is open.json, which the same hook reads: { source, root, id, title, link }, root being the
// checkout the panel shows, or null while the panel shows its list.
// The folder's changed file is the stamp the panel watches for issues changed outside it.
import { exec, home, readTextFile, writeTextFile } from "herdr";
import { fileKey } from "./file-key.js";
import { findScope } from "./trackers/linear.js";
/** @import { Issue, Tracker } from "./trackers/index.js" */

const SOURCE = "the Herdr issues panel";

export const contextFolder = () => `${home()}/.config/issues`;
export const changedStampPath = () => `${contextFolder()}/changed`;
const scopeFolder = () => `${contextFolder()}/scope`;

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

// Writes only a scope that changed. Repositories whose tracker has a single list publish nothing.
/** @param {string} repo @param {Tracker | null | undefined} tracker @param {string} [scopeId] */
export async function publishScope(repo, tracker, scopeId) {
  if (!tracker?.scopes) return;
  const text = JSON.stringify(
    { source: SOURCE, repo, tracker: tracker.kind, team: tracker.team ?? null, scope: describe(tracker, scopeId) },
    null,
    2,
  );
  const path = `${scopeFolder()}/${fileKey(repo)}.json`,
    previous = await readTextFile(path).catch(/** @returns {string | null} */ () => null);
  if (previous === text) return;
  await exec("mkdir", ["-p", scopeFolder()]);
  await writeTextFile(path, text, previous);
}

/** @type {string | undefined} */
let publishedOpenIssue;

// Publishes the issue the panel shows, or a null root when it shows the list. Writes only an issue that changed.
/** @param {string | null} root @param {Issue | null} issue */
export async function publishOpenIssue(root, issue) {
  const text = JSON.stringify(
    root && issue
      ? { source: SOURCE, root, id: issue.id, title: issue.title, link: issue.url ?? null }
      : { source: SOURCE, root: null },
  );
  if (text === publishedOpenIssue) return;
  publishedOpenIssue = text;
  const path = `${contextFolder()}/open.json`;
  try {
    const previous = await readTextFile(path).catch(/** @returns {string | null} */ () => null);
    if (previous === text) return;
    await exec("mkdir", ["-p", contextFolder()]);
    await writeTextFile(path, text, previous);
  } catch (e) {
    if (publishedOpenIssue === text) publishedOpenIssue = undefined;
    throw e;
  }
}
