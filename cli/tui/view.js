// Draws the panel's state as exactly `rows` lines, each { text, target }, target being what a click on it acts on.
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { PRIORITIES, STATUS_LABELS, waitingIssues } from "../../core/issue.js";
import { listedGroups, shownLeftovers } from "./groups.js";
import { isLabelMenu } from "./label-menu.js";
import { markdownLines } from "./markdown.js";
import { setupOptions, trackerName } from "./setup.js";
import { blue, bold, cyan, dim, green, magenta, normal, red, RESET, yellow } from "./styles.js";
import { clean, drawn, paragraph, truncate, truncateStart, width, wrap, wrapParts } from "./text.js";

const UNDERLINED = "4";
const INVERSE = "7";
const WITHOUT_TINTS = { heading: UNDERLINED, inProgressHeading: UNDERLINED, selection: INVERSE };
const COLOR_CODES = /\x1b\[3\dm/g;

const ACTIVITY_COLORS = { working: green, waiting: yellow };
const LIST_INDENT = 2;
const TEXT_INDENT = 4;
const MIN_ID_COLUMNS = 6;
const MIN_TEXT_COLUMNS = 2;
const MAX_TITLE_LINES = 2;
const MAX_PROBLEM_LINES = 2;
const MAX_BLOCKING_LINES = 2;
const HINT_GAP = 2;
const MIN_VALUE_COLUMNS = 2;

const STATUS_ICONS = {
  triage: { icon: "◇", color: magenta },
  backlog: { icon: "◌", color: dim },
  todo: { icon: "○", color: cyan },
  "in-progress": { icon: "◐", color: yellow },
  "in-review": { icon: "◕", color: green },
  blocked: { icon: "⊘", color: red },
  done: { icon: "✓", color: blue },
  canceled: { icon: "✕", color: dim },
};
const GROUP_ICON_STATUSES = { leftovers: "done" };
const UNKNOWN_STATUS_ICON = { icon: "?", color: red };
const statusIcon = (status) => STATUS_ICONS[status] ?? UNKNOWN_STATUS_ICON;

const PRIORITY_BARS = "▂▄▆█";
const PRIORITY_COLORS = { 1: red, 2: yellow };
const priorityBars = ({ priority }) => (priority ? PRIORITY_BARS.slice(0, PRIORITIES.length - priority) : "");

const line = (text = "", target = null) => ({ text, target });
const rule = (columns) => line(dim("─".repeat(columns)));
const message = (text, columns) => wrap(text, columns).map((each) => line(dim(each)));
const padded = (text, columns) => text + " ".repeat(Math.max(0, columns - width(stripVTControlCharacters(text))));

const activityLabel = (activity) => `● ${activity}`;

// A row across the pane whose attributes last through the colors inside `text`.
const filledRow = (codes, text, columns) =>
  `\x1b[${codes}m${padded(text, columns).replaceAll(RESET, `${RESET}\x1b[${codes}m`)}${RESET}`;
const selectedLine = (text, columns, target) => line(filledRow(INVERSE, text, columns), target);

// Draws [color, text] parts one after another, cutting off what doesn't fit in `columns`.
function drawParts(parts, columns) {
  let room = columns;
  return parts
    .map(([color, text]) => {
      const shown = truncate(text, room);
      room -= width(shown);
      return shown && color(shown);
    })
    .join("");
}

function groupHeading({ id, label, issues, collapsed }, { tints, selected }, columns) {
  const start = `${collapsed ? "▸" : "▾"} ${statusIcon(GROUP_ICON_STATUSES[id] ?? id).icon} `;
  const count = `  ${issues.length}`;
  const name = truncate(label, columns - width(start) - width(count));
  const heading = [
    [bold, `${start}${name}`],
    [dim, count],
  ];
  const tint = id === "in-progress" ? tints.inProgressHeading : tints.heading;
  return line(filledRow(selected ? tints.selection : tint, drawParts(heading, columns), columns), { groupId: id });
}

// The labels give way first, then the ID, then the agent's word, so that its dot always shows.
function factsLine(issue, activity, columns) {
  const { icon, color } = statusIcon(issue.status);
  const bars = priorityBars(issue);
  const barsColumns = bars && width(bars) + 1;
  const roomBeside = (agent) => columns - (agent && width(agent) + 1);
  const idRoom = (agent) => roomBeside(agent) - TEXT_INDENT - barsColumns;
  let agent = activity ? activityLabel(activity) : "";
  if (agent && idRoom(agent) < MIN_ID_COLUMNS) agent = "●";
  const room = roomBeside(agent);
  const facts = [
    [normal, " ".repeat(LIST_INDENT)],
    [color, icon],
    [normal, " "],
    [blue, truncate(clean(issue.id), idRoom(agent))],
    ...(bars
      ? [
          [normal, " "],
          [PRIORITY_COLORS[issue.priority] ?? normal, bars],
        ]
      : []),
    ...(issue.labels.length ? [[dim, ` ${issue.labels.map(clean).join(" · ")}`]] : []),
  ];
  const text = drawParts(facts, room);
  return agent ? `${padded(text, room)} ${ACTIVITY_COLORS[activity](agent)}` : text;
}

function issueLines(issue, { issues, activity, problems, selectionCodes }, columns) {
  const indent = Math.max(0, Math.min(TEXT_INDENT, columns - MIN_TEXT_COLUMNS));
  const blocking = waitingIssues(issue, issues).map(clean).join(", ");
  const indented = (text, maxLines, color) =>
    wrap(text, columns - indent, maxLines).map((each) => `${" ".repeat(indent)}${color(each)}`);
  return [
    factsLine(issue, activity, columns),
    ...indented(clean(issue.title), MAX_TITLE_LINES, normal),
    ...(blocking ? indented(`Blocking ${blocking}`, MAX_BLOCKING_LINES, dim) : []),
    ...indented(clean(problems.join(" ")), MAX_PROBLEM_LINES, yellow),
  ].map((text) => line(selectionCodes ? filledRow(selectionCodes, text, columns) : text, { issueId: issue.id }));
}

function listContent(state, columns) {
  const { issues, selectedId, selectedGroupId, agents } = state;
  const tints = state.tints ?? WITHOUT_TINTS;
  const problemsById = new Map(shownLeftovers(state).map(({ issue, problems }) => [issue.id, problems]));
  const lines = issues.length ? [] : message("No open issues", columns);
  let focus = [0, 0];
  for (const group of listedGroups(state)) {
    if (lines.length) lines.push(line());
    const headingSelected = group.id === selectedGroupId;
    if (headingSelected) focus = [lines.length, lines.length + 1];
    lines.push(groupHeading(group, { tints, selected: headingSelected }, columns));
    if (group.collapsed) continue;
    for (const issue of group.issues) {
      const activity = agents.get(issue.branch)?.activity;
      const problems = problemsById.get(issue.id) ?? [];
      const selected = issue.id === selectedId;
      const rows = issueLines(
        issue,
        { issues, activity, problems, selectionCodes: selected && tints.selection },
        columns,
      );
      if (selected) focus = [lines.length, lines.length + rows.length];
      lines.push(...rows);
    }
  }
  return { lines, focus };
}

const statusParts = ({ status }) => {
  const { icon, color } = statusIcon(status);
  return [
    [color, icon],
    [normal, ` ${STATUS_LABELS[status] ?? clean(status)}`],
  ];
};

const priorityParts = (issue) =>
  issue.priority
    ? [
        [PRIORITY_COLORS[issue.priority] ?? normal, priorityBars(issue)],
        [normal, ` ${PRIORITIES[issue.priority]}`],
      ]
    : [];

const textParts = (text) => (text ? [[normal, clean(text)]] : []);

const idParts = (ids) => (ids ?? []).flatMap((id, index) => [...(index ? [[normal, ", "]] : []), [blue, clean(id)]]);

const propertiesOf = (issue, activity) =>
  [
    ["Status", statusParts(issue)],
    ["Agent", activity ? [[ACTIVITY_COLORS[activity], activityLabel(activity)]] : []],
    ["Priority", priorityParts(issue)],
    ["Created by", textParts(issue.creator)],
    ["Assignee", textParts(issue.assignee)],
    ["Labels", textParts(issue.labels.join(", "))],
    ["Blocked by", idParts(issue.blockedBy)],
    ["Blocking", idParts(issue.blocks)],
    ["Branch", textParts(issue.branch)],
  ].filter(([, value]) => value.length);

function propertyRows(properties, columns) {
  const valueStart = widest(properties.map(([name]) => name)) + 1;
  const valueColumns = columns - valueStart;
  if (valueColumns < MIN_VALUE_COLUMNS) {
    return properties.flatMap(([name, value]) => [
      ...wrap(name, columns).map(dim),
      ...wrapParts(value, columns).map(drawn),
    ]);
  }
  return properties.flatMap(([name, value]) =>
    wrapParts(value, valueColumns).map((parts, index) =>
      index ? `${padTo("", valueStart)}${drawn(parts)}` : `${dim(name)}${padTo(name, valueStart)}${drawn(parts)}`,
    ),
  );
}

function detailContent({ detail, agents, noColor }, columns) {
  if (!detail.issue) return { lines: message("Loading issue…", columns) };
  const { issue } = detail;
  const formatted = (markdown) => markdownLines(markdown, columns, { noColor }).map((text) => line(text));
  const sectionHeading = (name) => line(dim(truncate(name.toUpperCase(), columns)));
  const comments = (issue.comments ?? []).flatMap((comment, index) => [
    ...(index ? [line()] : []),
    line(cyan(truncate(`${clean(comment.author)} · ${clean(comment.created).slice(0, 10)}`, columns))),
    ...formatted(comment.body),
  ]);
  return {
    lines: [
      line(blue(truncate(clean(issue.id), columns))),
      ...wrap(clean(issue.title), columns).map((text) => line(bold(text))),
      line(),
      sectionHeading("Properties"),
      ...propertyRows(propertiesOf(issue, agents.get(issue.branch)?.activity), columns).map((text) => line(text)),
      line(),
      sectionHeading("Description"),
      ...formatted(issue.body || "No description"),
      ...(comments.length ? [line(), sectionHeading("Comments"), ...comments] : []),
    ],
  };
}

const MENU_VALUE_PARTS = {
  status: (status) => [[normal, STATUS_LABELS[status]]],
  priority: (priority) => {
    const bars = priorityBars({ priority });
    return [
      [PRIORITY_COLORS[priority] ?? normal, bars],
      [normal, `${padTo(bars, PRIORITY_BARS.length)} ${PRIORITIES[priority]}`],
    ];
  },
};

function menuContent({ menu }, columns) {
  const lines = [line(bold(truncate(`Set ${menu.property} of ${clean(menu.issueId)}`, columns))), line()];
  menu.values.forEach((value, index) => {
    const text = drawParts([[normal, " "], ...MENU_VALUE_PARTS[menu.property](value)], columns);
    lines.push(index === menu.selected ? selectedLine(text, columns, { value }) : line(text, { value }));
  });
  return { lines, focus: [menu.selected + 2, menu.selected + 3] };
}

function newLabelLine(typed, columns) {
  const prompt = truncate(" New label: ", Math.floor(columns / 2));
  const text = truncateStart(typed, columns - width(prompt) - 1);
  return line(`${prompt}${text}${filledRow(INVERSE, "", 1)}`);
}

function labelMenuContent({ menu, repository }, columns) {
  const { issueId, names, saved, on, takesNew, typed, selected } = menu;
  const lines = [line(bold(truncate(`Set labels of ${clean(issueId)}`, columns))), line()];
  if (!names) return { lines: [...lines, ...message("Loading labels…", columns)] };
  if (takesNew && !saved.length) lines.push(...message(`${clean(issueId)} has no labels`, columns), line());
  if (!takesNew && !names.length) lines.push(...message(`${clean(repository.name)} has no labels`, columns));
  const first = lines.length;
  names.forEach((name, index) => {
    const text = truncate(` ${on.has(name) ? "☑" : "☐"} ${clean(name)}`, columns);
    const target = { label: name };
    const isSelected = index === selected && typed === null;
    lines.push(isSelected ? selectedLine(text, columns, target) : line(text, target));
  });
  if (typed !== null) lines.push(newLabelLine(typed, columns));
  const focused = typed === null ? first + selected : lines.length - 1;
  return { lines, focus: names.length || typed !== null ? [focused, focused + 1] : undefined };
}

const problemContent = ({ message, details }, columns, noColor) => ({
  lines: [
    ...wrap(clean(message), columns).map((text) => line(red(text))),
    ...(details ? [line(), ...markdownLines(details, columns, { noColor }).map((text) => line(text))] : []),
  ],
});

function setupContent({ setup, repository, noColor }, columns) {
  if (setup.problem) return problemContent(setup.problem, columns, noColor);
  const lines = [
    ...(setup.teams
      ? message("Choose the Linear team whose issues to show.", columns)
      : message(`${clean(repository.name)} has no issue tracker. Choose where to track its issues.`, columns)),
    line(),
  ];
  const first = lines.length;
  setupOptions(setup).forEach(({ name }, option) => {
    const text = truncate(` ${clean(name)}`, columns);
    lines.push(option === setup.selected ? selectedLine(text, columns, { option }) : line(text, { option }));
  });
  return { lines, focus: [first + setup.selected, first + setup.selected + 1] };
}

function shortenHome(folder) {
  const home = homedir();
  return folder === home || folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder;
}

const OPEN_A_REPOSITORY = "Run `issues tui` in a repository to see its issues.";
const FOCUS_A_REPOSITORY = "The panel follows the focused pane. Focus a pane in a repository to see its issues.";

const noRepositoryContent = ({ folder, hasAdapter }, columns) => ({
  lines: [
    ...message(`${clean(shortenHome(folder))} isn't in a git repository`, columns),
    line(),
    ...message(hasAdapter ? FOCUS_A_REPOSITORY : OPEN_A_REPOSITORY, columns),
  ],
});

function setupMode({ problem, teams }) {
  if (problem) return "problem";
  return teams ? "teams" : "trackers";
}

export function modeOf({ confirm, menu, setup, detail }) {
  if (confirm) return "confirm";
  if (isLabelMenu(menu)) return menu.typed === null ? "labels" : "typing";
  if (menu) return "menu";
  if (setup) return setupMode(setup);
  return detail ? "detail" : "list";
}

const activeId = ({ detail, selectedId }) => detail?.issueId ?? selectedId;

export const activeLeftover = (state) =>
  shownLeftovers(state).find(({ issue }) => issue.id === activeId(state))?.issue ?? null;

export function activeIssue(state) {
  const listed = state.issues?.find(({ id }) => id === activeId(state));
  return listed ?? activeLeftover(state) ?? state.detail?.issue ?? null;
}

function content(state, columns) {
  if (!state.folder) return { lines: message("Loading issues…", columns) };
  if (!state.repository) return noRepositoryContent(state, columns);
  if (isLabelMenu(state.menu)) return labelMenuContent(state, columns);
  if (state.menu) return menuContent(state, columns);
  if (state.setup) return setupContent(state, columns);
  if (state.detail) return detailContent(state, columns);
  if (state.issues) return listContent(state, columns);
  return { lines: state.notice?.tone === "error" ? [] : message("Loading issues…", columns) };
}

function issueActionHints(state) {
  if (state.working) return [];
  const hasAgent = state.agents.has(activeIssue(state)?.branch);
  const isLeftover = activeLeftover(state) !== null;
  const offersAgent = state.hasAdapter && (hasAgent || !isLeftover);
  return [
    ["s", "status"],
    ...(state.prioritized ? [["p", "priority"]] : []),
    ["t", "labels"],
    ["e", "edit"],
    ...(offersAgent ? [["w", hasAgent ? "open agent" : "start"]] : []),
    ...(isLeftover ? [["c", "clean up"]] : []),
  ];
}

const labelMenuHints = ({ names, takesNew }) => [
  ...(names?.length
    ? [
        ["↑↓", "select"],
        ["space", "on/off"],
      ]
    : []),
  ...(takesNew ? [["n", "new label"]] : []),
  ...(names?.length ? [["enter", "save"]] : []),
  ["esc", "cancel"],
];

function hintsFor(state) {
  const mode = modeOf(state);
  if (mode === "confirm")
    return [
      ["y", state.confirm.action],
      ["any other key", "cancel"],
    ];
  if (mode === "menu")
    return [
      ["↑↓", "select"],
      ["enter", "set"],
      ["esc", "cancel"],
    ];
  if (mode === "labels") return labelMenuHints(state.menu);
  if (mode === "typing")
    return [
      ["enter", "add"],
      ["esc", "cancel"],
    ];
  if (!state.repository) return [["q", "close"]];
  const issueActions = issueActionHints(state);
  const always = [
    ["r", "refresh"],
    ["q", "close"],
  ];
  if (mode === "problem") return [["↑↓", "scroll"], ["esc", "back"], ...always];
  if (mode === "trackers" || mode === "teams") {
    const back = mode === "teams" ? [["esc", "back"]] : [];
    return [["↑↓", "select"], ...(state.working ? [] : [["enter", "choose"], ...back]), ...always];
  }
  if (mode === "detail") {
    const scroll = state.detail.issue ? [["↑↓", "scroll"]] : [];
    return [...scroll, ["esc", "back"], ...issueActions, ...always];
  }
  if (state.selectedGroupId) return [["↑↓", "select"], ["space", "expand"], ...always];
  if (!state.selectedId) return always;
  return [["↑↓", "select"], ["enter", "open"], ["space", "collapse"], ...issueActions, ...always];
}

const padTo = (text, columns) => " ".repeat(Math.max(0, columns - width(text)));
const widest = (texts) => Math.max(...texts.map(width));

function hintGrid(hints, gridColumns) {
  const cells = Array.from({ length: gridColumns }, (_, column) => {
    const inColumn = hints.filter((_, index) => index % gridColumns === column);
    return { key: widest(inColumn.map(([key]) => key)), action: widest(inColumn.map(([, action]) => action)) };
  });
  const total = cells.reduce((sum, { key, action }) => sum + key + 1 + action, HINT_GAP * (gridColumns - 1));
  const draw = () =>
    Array.from({ length: Math.ceil(hints.length / gridColumns) }, (_, row) =>
      hints
        .slice(row * gridColumns, (row + 1) * gridColumns)
        .map(([key, action], column, { length }) => {
          const gap = column < length - 1 ? padTo(action, cells[column].action + HINT_GAP) : "";
          return `${bold(key)}${padTo(key, cells[column].key + 1)}${dim(action)}${gap}`;
        })
        .join(""),
    );
  return { total, draw };
}

function unalignedHint([key, action], columns) {
  if (width(key) + 1 + width(action) <= columns) return [`${bold(key)} ${dim(action)}`];
  return [...wrap(key, columns).map(bold), ...wrap(action, columns).map(dim)];
}

function hintLines(hints, columns) {
  for (let gridColumns = hints.length; gridColumns > 0; gridColumns -= 1) {
    const grid = hintGrid(hints, gridColumns);
    if (grid.total <= columns) return grid.draw();
  }
  return hints.flatMap((hint) => unalignedHint(hint, columns));
}

function footer(state, columns) {
  const color = { error: red, busy: yellow }[state.notice?.tone] ?? ((text) => text);
  const text = clean(state.confirm ? state.confirm.question : state.notice?.text);
  const items = (state.confirm ?? state.notice)?.items ?? [];
  const hidesProblems = state.confirm || state.notice?.tone === "busy";
  const problems = hidesProblems
    ? []
    : [state.adapterProblem, state.agentsProblem, state.leftoversProblem].filter(Boolean);
  return [
    rule(columns),
    ...problems.flatMap((problem) => wrap(clean(problem), columns, 4)).map((each) => line(red(each))),
    ...wrap(text, columns, 4).map((each) => line(color(each))),
    ...items
      .flatMap((item) => paragraph([[normal, clean(item)]], columns, { marker: [normal, "• "] }))
      .map((each) => line(color(each))),
    ...hintLines(hintsFor(state), columns).map((text) => line(text)),
  ];
}

function scrolled(scroll, focus, room, length) {
  let top = scroll;
  if (focus && focus[1] > top + room) top = focus[1] - room;
  if (focus && focus[0] < top) top = focus[0] <= 1 ? 0 : focus[0];
  return Math.max(0, Math.min(top, length - room));
}

// The names give way before the open issue's ID does.
function headerText({ repository, trackerKind, detail }, columns) {
  const names = repository
    ? [repository.name, trackerName(trackerKind)].filter(Boolean).map(clean).join(" › ")
    : "Issues";
  const openIssue = detail ? ` · ${clean(detail.issueId)}` : "";
  return truncate(`${truncate(names, columns - width(openIssue))}${openIssue}`, columns);
}

export function render(state, { columns, rows }) {
  const header = [line(bold(headerText(state, columns))), rule(columns)];
  const foot = footer(state, columns).slice(0, Math.max(0, rows - header.length - 1));
  const room = Math.max(0, rows - header.length - foot.length);
  const { lines, focus } = content(state, columns);
  const scroll = scrolled(state.scroll, focus, room, lines.length);
  const body = lines.slice(scroll, scroll + room);
  const padding = Array.from({ length: room - body.length }, () => line());
  const drawn = [...header, ...body, ...padding, ...foot].slice(0, rows);
  const withoutColor = ({ text, target }) => line(text.replace(COLOR_CODES, ""), target);
  return { lines: state.noColor ? drawn.map(withoutColor) : drawn, scroll, room };
}
