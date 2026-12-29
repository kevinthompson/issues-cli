// Draws an issue's Markdown as lines for a terminal pane: headings, lists, code blocks, inline code, bold text and
// links. Everything else is drawn as typed. Each line's own text is cleaned before any style is added.
import { bold, both, cyan, dim, normal, underlined } from "./styles.js";
import { clean, paragraph, width } from "./text.js";

const HEADING = /^#{1,6} /;
const TABLE_ROW = /^ *\|/;
const LIST_ITEM = /^( *)([-*+]|\d+[.)]) +(.*)$/;
const CHECKBOX = /^\[([ xX])\](?: +|$)/;
const OPENING_FENCE = /^( *(?:(?:[-*+]|\d+[.)]) +)?)(`{3,}(?!.*`)|~{3,})/;
const CLOSING_FENCE = /^ *(`+|~+) *$/;

const UNMARKED_TEXT = /[^\\`*_[<h]+|`+|./sy;
const ESCAPED = /\\([!-/:-@[-`{-~])/y;
const CODE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/sy;
const LINK =
  /(?<!!)\[((?:\\.|\[[^[\]]*\]|[^\\[\]])+)\]\((?=[^\s)])([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?: +(?:"[^"\n]*"|'[^'\n]*'))?\)/sy;
const BRACKETED_URL = /<(https?:\/\/[^\s<>]+)>/y;
const BARE_URL = /(?<!\w)https?:\/\/[^\s<>`]*[^\s<>`.,;:!?*_'"()[\]{}|]/y;
const BOLD_MARK = /\*\*(?=\S)|(?<!\w)__(?=\S)/y;
// `__init__` is far more often a name than bold text.
const UNDERSCORED_NAME = /^__\w+__$/;

const GUTTER = "│ ";
const MIN_CODE_COLUMNS = 2;
const codeColor = cyan;
const headingColor = both(bold, underlined);

function matchAt(pattern, text, at) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

// The escaped character, inline code or link starting at `at`, inside which no other mark is read.
function unitAt(text, at, noColor) {
  const unit = ([{ length }], partsIn) => ({ length, partsIn });
  const escaped = matchAt(ESCAPED, text, at);
  if (escaped) return unit(escaped, (color) => [[color, escaped[1]]]);
  const code = matchAt(CODE, text, at);
  if (code?.[2].trim()) {
    const shown = noColor ? code[0] : code[2].replace(/^ +| +$/g, "");
    return unit(code, (color) => [[both(color, codeColor), shown]]);
  }
  const link = matchAt(LINK, text, at);
  if (link) return unit(link, (color) => linkParts(link[1], link[2], color, noColor));
  const url = matchAt(BRACKETED_URL, text, at) ?? matchAt(BARE_URL, text, at);
  return url && unit(url, (color) => [[both(color, underlined), url[1] ?? url[0]]]);
}

function linkParts(label, address, color, noColor) {
  const parts = inlineParts(label, both(color, underlined), noColor);
  if (parts.map(([, text]) => text).join("") === address) return parts;
  return [...parts, [color, " "], [both(color, dim), `(${address})`]];
}

// `unclosedMarks` collects the marks that nothing after `at` closes, so that each is searched for only once.
function boldAt(text, at, noColor, unclosedMarks) {
  const mark = matchAt(BOLD_MARK, text, at)?.[0];
  if (!mark || unclosedMarks.has(mark)) return null;
  const start = at + mark.length;
  const closesAt = (end) =>
    end > start &&
    text.startsWith(mark, end) &&
    /\S/.test(text[end - 1]) &&
    !(mark === "__" ? /\w/ : /\*/).test(text[end + mark.length] ?? "");
  let end = start;
  while (end < text.length && !closesAt(end)) {
    end += unitAt(text, end, noColor)?.length ?? matchAt(UNMARKED_TEXT, text, end)[0].length;
  }
  if (end >= text.length) {
    unclosedMarks.add(mark);
    return null;
  }
  const length = end + mark.length - at;
  if (UNDERSCORED_NAME.test(text.slice(at, at + length))) return null;
  return { length, partsIn: (color) => inlineParts(text.slice(start, end), both(color, bold), noColor) };
}

function inlineParts(text, color, noColor) {
  const parts = [];
  const unclosedMarks = new Set();
  for (let at = 0; at < text.length;) {
    const marked = unitAt(text, at, noColor) ?? boldAt(text, at, noColor, unclosedMarks);
    const plain = marked ? "" : matchAt(UNMARKED_TEXT, text, at)[0];
    parts.push(...(marked ? marked.partsIn(color) : [[color, plain]]));
    at += marked ? marked.length : plain.length;
  }
  return parts;
}

function splitRows(parts) {
  const rows = [[]];
  for (const [color, text] of parts) {
    text.split("\n").forEach((piece, index) => {
      if (index) rows.push([]);
      if (piece) rows.at(-1).push([color, piece]);
    });
  }
  return rows;
}

function listMarker(typedMarker, checkbox, check) {
  if (/\d/.test(typedMarker)) return typedMarker;
  if (!checkbox) return "•";
  return check === " " ? "☐" : "☑";
}

function rowLayout(row) {
  if (HEADING.test(row)) return { text: row.replace(HEADING, "") };
  const item = row.match(LIST_ITEM);
  if (!item) return { indent: row.match(/^ */)[0], text: row.trimStart() };
  const [, indent, typedMarker, itemText] = item;
  const [checkbox, check] = (!/\d/.test(typedMarker) && itemText.match(CHECKBOX)) || [""];
  const marker = [dim, `${listMarker(typedMarker, checkbox, check)} `];
  return { indent, marker, text: itemText.slice(checkbox.length) };
}

// Marks are read across a block's rows, since text wrapped by hand can break a line inside them.
function blockLines(rows, columns, noColor) {
  const layouts = rows.map(rowLayout);
  const color = HEADING.test(rows[0]) ? headingColor : normal;
  const parts = inlineParts(layouts.map(({ text }) => text).join("\n"), color, noColor);
  return splitRows(parts).flatMap((rowParts, index) => paragraph(rowParts, columns, layouts[index]));
}

function codeLines(rows, fenceColumn, columns) {
  const indent = " ".repeat(Math.min(fenceColumn, Math.floor(columns / 3)));
  const hasGutter = columns - indent.length - GUTTER.length >= MIN_CODE_COLUMNS;
  const start = `${indent}${hasGutter ? dim(GUTTER) : ""}`;
  const room = columns - indent.length - (hasGutter ? GUTTER.length : 0);
  return rows.flatMap((row) => {
    const code = row.slice(Math.min(row.match(/^ */)[0].length, fenceColumn));
    const layout = { indent: code.match(/^ */)[0] };
    const lines = width(code) <= room ? [code && codeColor(code)] : paragraph([[codeColor, code]], room, layout);
    return lines.map((line) => `${start}${line}`);
  });
}

const isPlainRow = (row) =>
  Boolean(row.trim()) && ![HEADING, TABLE_ROW, LIST_ITEM, OPENING_FENCE].some((pattern) => pattern.test(row));

function blockEnd(rows, start) {
  const takesMoreRows = isPlainRow(rows[start]) || LIST_ITEM.test(rows[start]);
  let end = start + 1;
  while (takesMoreRows && end < rows.length && isPlainRow(rows[end])) end += 1;
  return end;
}

// Where the code block opened at `start` closes. One that never does holds the rest of the text.
function closingFenceAt(rows, start, fence) {
  const isClosing = (row) => row.match(CLOSING_FENCE)?.[1].startsWith(fence);
  const index = rows.findIndex((row, at) => at > start && isClosing(row));
  return index < 0 ? null : index;
}

// The lines of `markdown`. Without color, inline code keeps its backticks, which then tell it apart.
export function markdownLines(markdown, columns, { noColor = false } = {}) {
  const rows = String(markdown ?? "")
    .split(/\r?\n/)
    .map((row) => clean(row.replace(/\t/g, "  ")));
  const lines = [];
  for (let at = 0; at < rows.length;) {
    const [, beforeFence, fence] = rows[at].match(OPENING_FENCE) ?? [];
    if (fence) {
      const closing = closingFenceAt(rows, at, fence);
      if (closing === null) lines.push(...blockLines([rows[at]], columns, noColor));
      else if (beforeFence.trim()) lines.push(...blockLines([beforeFence], columns, noColor));
      lines.push(...codeLines(rows.slice(at + 1, closing ?? rows.length), beforeFence.length, columns));
      at = closing === null ? rows.length : closing + 1;
    } else {
      const end = blockEnd(rows, at);
      lines.push(...blockLines(rows.slice(at, end), columns, noColor));
      at = end;
    }
  }
  return lines;
}
