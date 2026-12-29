// Choosing the tracker of a repository that has none, kept in the panel's `state.setup` while its screens show.
const TRACKERS = [
  { kind: "linear", name: "Linear" },
  { kind: "github", name: "GitHub Issues" },
  { kind: "beads", name: "Beads" },
];

export const trackerName = (trackerKind) => TRACKERS.find(({ kind }) => kind === trackerKind)?.name;

export const setupOptions = (setup) => setup.teams ?? TRACKERS;

export function createSetup({ state, tracker, work, paint }) {
  function show(changes) {
    Object.assign(state.setup, changes);
    state.scroll = 0;
  }

  function enter() {
    if (state.setup) return;
    const setup = { teams: null, selected: 0, problem: null };
    const nothing = {
      issues: null,
      leftovers: [],
      leftoversProblem: null,
      selectedId: null,
      detail: null,
      menu: null,
      confirm: null,
    };
    Object.assign(state, nothing, { setup, scroll: 0 });
  }

  function leave() {
    if (state.setup) Object.assign(state, { setup: null, confirm: null, scroll: 0 });
  }

  // Runs a step of the setup, whose outcome shows only while the panel is still on the setup it was chosen in.
  function takeStep(message, step) {
    const { setup, repository } = state;
    const isShown = () => state.setup === setup;
    return work(message, async () => {
      try {
        return await step(repository, isShown);
      } catch (error) {
        if (isShown()) show({ problem: error });
      }
    });
  }

  async function save({ root }, isShown, { kind, name }, team) {
    await tracker.saveTracker(root, kind, team);
    if (!isShown()) return;
    leave();
    return `Tracker set to ${name}`;
  }

  function askToCreateDatabase(beads) {
    state.confirm = {
      question: `Create a Beads database in the main checkout of ${state.repository.name}?`,
      action: "create",
      accept: () =>
        takeStep("Creating the Beads database…", async (repository, isShown) => {
          await tracker.createBeadsDatabase(repository.root);
          return save(repository, isShown, beads);
        }),
    };
  }

  const chooseTracker = (chosen) =>
    takeStep(`Checking ${chosen.name}…`, async (repository, isShown) => {
      try {
        await tracker.checkTracker(repository.root, chosen.kind);
      } catch (error) {
        if (!error.needsDatabase) throw error;
        if (isShown()) askToCreateDatabase(chosen);
        return;
      }
      if (chosen.kind !== "linear") return save(repository, isShown, chosen);
      const teams = await tracker.listTeams(repository.root);
      if (!teams.length) throw new Error("The Linear API key can't see any teams");
      if (isShown()) show({ teams, selected: 0 });
    });

  const chooseTeam = (team) =>
    takeStep(`Setting the tracker to ${team.name}…`, (repository, isShown) =>
      save(repository, isShown, { kind: "linear", name: `Linear team ${team.name}` }, team.key),
    );

  function move(step) {
    const { setup } = state;
    setup.selected = Math.max(0, Math.min(setupOptions(setup).length - 1, setup.selected + step));
    paint();
  }

  function choose(index = state.setup.selected) {
    if (state.working) return;
    const { setup } = state;
    setup.selected = index;
    const option = setupOptions(setup)[index];
    return setup.teams ? chooseTeam(option) : chooseTracker(option);
  }

  function back() {
    if (state.working) return;
    show(state.setup.problem ? { problem: null } : { teams: null, selected: 0 });
    paint();
  }

  return { enter, leave, move, choose, back };
}
