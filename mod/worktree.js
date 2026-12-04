// The Herdr space showing a checkout: the space a worktree is open in, and the linked worktree on a branch with
// the space showing it.

/**
 * @import { SpaceInfo } from "herdr"
 * @import { Project, RepositoryState } from "./core.js"
 */
import { spaces, panes } from "herdr";
import { worktreeFor as checkedOutWorktree } from "./core.js";

/**
 * @param {string | null} folder
 * @param {string} path
 */
const isInside = (folder, path) => folder === path || folder?.startsWith(`${path}/`);

/**
 * @param {string} path
 * @param {string | null} [on]
 * @returns {SpaceInfo | null}
 */
export function spaceShowing(path, on) {
  const paneList = panes();
  return (
    spaces().find((space) => {
      if ((space.machine ?? null) !== (on ?? null)) return false;
      const tabs = new Set(space.tabs.map((tab) => tab.id));
      const folder = paneList.find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd ?? space.folder;
      return isInside(folder, path);
    }) ?? null
  );
}

// The linked worktree checked out on `branch`: { path, branch, on, main: the main checkout, space }.
/**
 * @param {string | null} branch
 * @param {Project} project
 */
export async function worktreeFor(branch, project) {
  const worktree = await checkedOutWorktree(branch, project);
  return worktree && { ...worktree, space: spaceShowing(worktree.path, worktree.on) };
}

// The space showing the branch's worktree right now, or null.
/**
 * @param {RepositoryState | null | undefined} repository
 * @param {string | null} branch
 */
export function worktreeSpace(repository, branch) {
  const worktree = branch && repository?.worktrees.find((each) => each.branch === branch);
  return worktree ? spaceShowing(worktree.path, worktree.on) : null;
}
