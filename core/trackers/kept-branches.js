// The branches issues keep when their titles change. Every tracker names an issue's branch after its title, so before
// a new title is saved, a branch that already exists is recorded in the repository's own git configuration, as
// issues.<issue ID>.branch, which every worktree shares. A record counts only while its branch exists, here or as of
// the last fetch from origin.
import { exec } from "../host.js";
/** @import { ExecResult } from "../host.js" */

/**
 * @param {string} root
 * @param {string[]} args
 */
async function git(root, args) {
  const result = await exec("git", args, { cwd: root }).catch(/** @returns {ExecResult | null} */ () => null);
  return { ok: result?.code === 0, out: (result?.stdout ?? "").trim(), err: (result?.stderr ?? "").trim() };
}

/** @param {string} root */
async function existingBranches(root) {
  const refs = await git(root, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  return new Set(refs.out.split("\n").map((ref) => ref.replace(/^refs\/(heads|remotes\/origin)\//, "")));
}

// Each issue's recorded branch, by the issue's ID.
/**
 * @param {string} root
 * @returns {Promise<Map<string, string>>}
 */
export async function keptBranches(root) {
  const { out } = await git(root, ["config", "--local", "--get-regexp", "^issues\\..*\\.branch$"]);
  if (!out) return new Map();
  const existing = await existingBranches(root);
  return new Map(
    out
      .split("\n")
      .map((line) => /^issues\.(.+)\.branch (.+)$/.exec(line))
      .filter((match) => match && existing.has(match[2]))
      .map(([, id, branch]) => /** @type {[string, string]} */ ([id, branch])),
  );
}

// Records `branch`, the one the issue's title gives before it changes, unless no such branch exists or the issue
// already keeps one.
/**
 * @param {string} root
 * @param {string} id
 * @param {string | null} branch
 */
export async function keepBranch(root, id, branch) {
  if (!branch || (await keptBranches(root)).has(id) || !(await existingBranches(root)).has(branch)) return;
  const saved = await git(root, ["config", "--local", `issues.${id}.branch`, branch]);
  if (!saved.ok)
    throw new Error(`Couldn't record that ${id} is on ${branch}, so its title wasn't changed: ${saved.err}`);
}
