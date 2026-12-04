// Everything core/ offers its runners in one module: the entry the mod's bundle (scripts/build-mod-core.js) is
// built from. The runner provides the host (host.js) before calling any of it.
export * from "./config-folder.js";
export * from "./file-key.js";
export * from "./issue.js";
export * from "./lookups.js";
export * from "./merge.js";
export * from "./package-managers.js";
export * from "./pull-request-checks.js";
export * from "./repository.js";
export * from "./shared-context.js";
export * from "./worktree.js";
export * from "./trackers/index.js";
export * from "./trackers/beads.js";
export * from "./trackers/github.js";
export * from "./trackers/labels.js";
export * from "./trackers/linear.js";
export * from "./trackers/linear-project-icons.js";
export * from "./trackers/problems.js";
export * from "./trackers/setting.js";

/** @typedef {import("./host.js").Host} Host */
// Types several modules import from their origin, which a star export would otherwise find ambiguous.
/**
 * @typedef {import("./trackers/index.js").Issue} Issue
 * @typedef {import("./trackers/index.js").IssueChanges} IssueChanges
 * @typedef {import("./trackers/index.js").Project} Project
 * @typedef {import("./trackers/index.js").PullRequest} PullRequest
 * @typedef {import("./trackers/index.js").Tracker} Tracker
 * @typedef {import("./trackers/index.js").TrackerScope} TrackerScope
 * @typedef {import("./trackers/setting.js").Setting} Setting
 */
