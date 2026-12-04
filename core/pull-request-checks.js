// The checks on a branch's pull request, read with `gh pr checks`: { failing, pending }, each a list of check
// names, or { error } when gh's answer can't be read. `issues finish` (cli/finish.js) and the panel's finished spaces
// (finished-spaces.js) wait on them when waitForChecks is true.
import { exec } from "./host.js";

const FAILED_BUCKETS = ["fail", "cancel"];

// gh exits non-zero while checks fail or run, so its JSON is read whatever the exit status.
/**
 * @param {string} branch
 * @param {{ cwd: string, on?: string | null }} where
 * @returns {Promise<{ failing: string[], pending: string[], error?: undefined } | { error: string, failing?: undefined, pending?: undefined }>}
 */
export async function pullRequestChecks(branch, { cwd, on = null }) {
  const result = await exec("gh", ["pr", "checks", branch, "--json", "name,bucket"], { cwd, on }).catch(
    (/** @type {any} */ error) => ({ stdout: "", stderr: String(error?.message ?? error) }),
  );
  try {
    /** @type {{ name: string, bucket: string }[]} */
    const list = JSON.parse((result.stdout ?? "").trim());
    return {
      failing: list.filter((check) => FAILED_BUCKETS.includes(check.bucket)).map((check) => check.name),
      pending: list.filter((check) => check.bucket === "pending").map((check) => check.name),
    };
  } catch {
    const err = (result.stderr ?? "").trim();
    if (/no checks reported/i.test(err)) return { failing: [], pending: [] };
    return { error: err || "gh pr checks printed nothing" };
  }
}
