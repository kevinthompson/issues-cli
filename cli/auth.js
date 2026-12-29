// Checks the credentials a tracker needs for a project, { root, on }, each check throwing the SetupProblem it finds,
// and makes a missing Beads database.
import { mainCheckout } from "../core/repository.js";
import { linearClient } from "../core/trackers/linear.js";
import { checkGitHubLogin } from "../core/trackers/github.js";
import { checkBeads, checkBeadsDatabase, checkBeadsInstalled, initializeBeads } from "../core/trackers/beads.js";

// Linear's client asks the API nothing until it's called. Only Beads' check needs the project, which it's given as a
// function so the others work outside a repository.
export const AUTH_CHECKS = {
  linear: linearClient,
  github: checkGitHubLogin,
  beads: async (findProject) => {
    const { root, on } = await findProject();
    await checkBeads(await mainCheckout(root, on));
  },
};

// Makes the main checkout's Beads database, leaving one that exists as it is.
export async function initializeMissingBeads({ root, on }) {
  const main = await mainCheckout(root, on);
  await checkBeadsInstalled(main);
  const hasDatabase = await checkBeadsDatabase(main).then(
    () => true,
    () => false,
  );
  if (!hasDatabase) await initializeBeads(main);
  await checkBeads(main);
}
