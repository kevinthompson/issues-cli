// What a terminal sends, as { key }, { mouse } and { background } events, the last being how bright its background is,
// which it answers BACKGROUND_QUERY with. Pasted text is dropped, so its letters never act as keys, and neither do an
// answer's, however it is split into chunks.
import { brightnessOf } from "./tints.js";

export const BACKGROUND_QUERY = "\x1b]11;?\x1b\\";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
// An answer, or as much of one as has arrived.
const ANSWER = String.raw`\x1b\](?:1(?:1(?:;([rgba\da-f:/]{0,24}))?)?)?`;
const ANSWER_END = String.raw`(?:\x07|\x1b\\)`;
const UNFINISHED = new RegExp(`(?:${ANSWER}\\x1b?|\\x1b)$`, "i");
const EVENT = new RegExp(
  String.raw`\x1b\[<(\d+);(\d+);(\d+)([Mm])|${ANSWER}${ANSWER_END}?|\x1b\[[\d;]*[A-Za-z~]|\x1bO[A-Z]|[\s\S]`,
  "giu",
);
const KEY_NAMES = {
  "\x1b[A": "up",
  "\x1bOA": "up",
  "\x1b[B": "down",
  "\x1bOB": "down",
  "\x1b[C": "right",
  "\x1bOC": "right",
  "\x1b[D": "left",
  "\x1bOD": "left",
  "\x1b[5~": "pageup",
  "\x1b[6~": "pagedown",
  "\r": "enter",
  "\n": "enter",
  "\x1b": "escape",
  "\x03": "interrupt",
  "\x7f": "backspace",
  "\b": "backspace",
};
const WHEEL = { 64: "wheelup", 65: "wheeldown" };

function mouseEvent([, button, column, row, state]) {
  if (WHEEL[button]) return { key: WHEEL[button] };
  return button === "0" && state === "M" ? { mouse: { column: Number(column) - 1, row: Number(row) - 1 } } : null;
}

function eventOf(match) {
  const [text, button, , , , background] = match;
  if (button !== undefined) return mouseEvent(match);
  if (!text.startsWith("\x1b]")) return { key: KEY_NAMES[text] ?? text };
  const brightness = brightnessOf(background ?? "");
  return brightness === null ? null : { background: brightness };
}

// Reads chunks into events. An unfinished answer is kept until its rest arrives. So is a chunk's final escape while
// `expectsAnswer()` says that one may start with it, and `releaseEscape` then gives the key press if nothing follows.
export function inputReader({ expectsAnswer = () => false } = {}) {
  let pasting = false;
  let unfinished = "";

  function read(chunk) {
    const events = [];
    let rest = unfinished + chunk;
    unfinished = "";
    while (rest) {
      const marker = pasting ? PASTE_END : PASTE_START;
      const at = rest.indexOf(marker);
      let part = at < 0 ? rest : rest.slice(0, at);
      if (!pasting) {
        const [tail = ""] = at < 0 ? (part.match(UNFINISHED) ?? []) : [];
        if (tail !== "\x1b" || expectsAnswer()) unfinished = tail;
        part = part.slice(0, part.length - unfinished.length);
        events.push(...[...part.matchAll(EVENT)].map(eventOf).filter(Boolean));
      }
      if (at < 0) break;
      pasting = !pasting;
      rest = rest.slice(at + marker.length);
    }
    return events;
  }

  function releaseEscape() {
    if (unfinished !== "\x1b") return [];
    unfinished = "";
    return [{ key: "escape" }];
  }

  return { read, releaseEscape };
}
