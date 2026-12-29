// Turning an issue's labels on and off, kept in the panel's `state.menu` while it shows. Nothing is saved until the
// person confirms, and only the labels they changed are, so that one added elsewhere meanwhile stays. In a tracker
// without a list of labels, they can also type a new one, `typed` being its text so far.
import { listedGroups } from "./groups.js";
import { clean } from "./text.js";

const PROPERTY = "labels";

export const isLabelMenu = (menu) => menu?.property === PROPERTY;

const inOrder = (names) => [...new Set(names)].sort((one, other) => one.localeCompare(other));

export function createLabelMenu({ state, tracker, work, paint, notify, showMenu, closeMenu }) {
  const listedLabels = () => listedGroups(state).flatMap(({ issues }) => issues.flatMap(({ labels }) => labels));

  async function open(issue) {
    const { root } = state.repository;
    const menu = { property: PROPERTY, issueId: issue.id, names: null, typed: null, selected: 0 };
    showMenu(menu);
    try {
      const { issueLabels, names, groups } = await tracker.listLabels(root, issue.id);
      if (state.menu !== menu) return;
      Object.assign(menu, {
        names: inOrder([...issueLabels, ...(names ?? listedLabels())]),
        saved: issueLabels,
        on: new Set(issueLabels),
        groups,
        takesNew: names === null,
      });
      paint();
    } catch (error) {
      if (state.menu !== menu) return;
      closeMenu();
      notify("error", error.message);
    }
  }

  function turnOn({ on, groups }, name) {
    const isRival = (other) => groups[name] !== undefined && groups[other] === groups[name];
    [...on].filter(isRival).forEach((rival) => on.delete(rival));
    on.add(name);
  }

  function toggle(name = state.menu.names?.[state.menu.selected]) {
    const { menu } = state;
    if (name === undefined || menu.typed !== null) return;
    menu.selected = menu.names.indexOf(name);
    if (menu.on.has(name)) menu.on.delete(name);
    else turnOn(menu, name);
    paint();
  }

  function move(step) {
    const { menu } = state;
    if (!menu.names) return;
    menu.selected = Math.max(0, Math.min(menu.names.length - 1, menu.selected + step));
    paint();
  }

  function save() {
    const { issueId, names, saved, on, takesNew } = state.menu;
    if (!names) return;
    const { root } = state.repository;
    const changes = {
      addLabels: [...on].filter((name) => !saved.includes(name)),
      removeLabels: saved.filter((name) => !on.has(name)),
      createLabels: takesNew,
    };
    closeMenu();
    if (!changes.addLabels.length && !changes.removeLabels.length) return;
    return work(`Setting labels of ${issueId}…`, async () => {
      await tracker.setLabels(root, issueId, changes);
      return `Labels of ${issueId} set`;
    });
  }

  function setTyped(typed) {
    state.menu.typed = typed;
    paint();
  }

  const startTyping = () => state.menu.takesNew && setTyped("");
  const stopTyping = () => setTyped(null);

  function addTyped() {
    const { menu } = state;
    const name = menu.typed.trim();
    menu.typed = null;
    if (name) {
      menu.names = inOrder([...menu.names, name]);
      menu.selected = menu.names.indexOf(name);
      turnOn(menu, name);
    }
    paint();
  }

  // Other keys have names longer than a character, or are control characters, which `clean` drops.
  function type(key) {
    const { typed } = state.menu;
    if (key === "enter") return addTyped();
    if (key === "escape") return stopTyping();
    if (key === "backspace") return setTyped([...typed].slice(0, -1).join(""));
    if ([...key].length === 1 && clean(key)) setTyped(typed + clean(key));
  }

  return { open, toggle, move, save, startTyping, type };
}
