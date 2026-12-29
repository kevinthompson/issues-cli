// Text for a terminal pane: untrusted text made safe to print, measured and wrapped in columns.
import { stripVTControlCharacters } from "node:util";

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/gu;
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const WIDE =
  /^[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]$/u;

export const clean = (text) =>
  stripVTControlCharacters(String(text ?? ""))
    .replace(/\s/g, " ")
    .replace(INVISIBLE, "");

const characterWidth = (character) => (ZERO_WIDTH.test(character) ? 0 : WIDE.test(character) ? 2 : 1);

export const width = (text) => [...text].reduce((total, character) => total + characterWidth(character), 0);

function takeColumns(text, columns) {
  let taken = "";
  let used = 0;
  for (const character of text) {
    used += characterWidth(character);
    if (used > columns) break;
    taken += character;
  }
  return taken;
}

export function truncate(text, columns) {
  if (width(text) <= columns) return text;
  return columns < 1 ? "" : `${takeColumns(text, columns - 1)}…`;
}

export function wrap(text, columns, maxLines = Infinity) {
  const room = Math.max(2, columns);
  const lines = [];
  let line = "";
  for (let word of text.split(" ").filter(Boolean)) {
    if (line && width(line) + 1 + width(word) <= room) {
      line += ` ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (width(word) > room) {
      const head = takeColumns(word, room);
      lines.push(head);
      word = word.slice(head.length);
    }
    line = word;
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), truncate(`${lines[maxLines - 1]}…`, room)];
}
