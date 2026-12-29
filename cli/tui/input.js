// What a terminal sends, as { key } and { mouse } events. Pasted text is dropped, so its letters never act as keys.
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const EVENT = /\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[[\d;]*[A-Za-z~]|\x1bO[A-Z]|[\s\S]/gu;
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
};
const WHEEL = { 64: "wheelup", 65: "wheeldown" };

function mouseEvent([, button, column, row, state]) {
  if (WHEEL[button]) return { key: WHEEL[button] };
  return button === "0" && state === "M" ? { mouse: { column: Number(column) - 1, row: Number(row) - 1 } } : null;
}

export function inputReader() {
  let pasting = false;
  return (chunk) => {
    const events = [];
    let rest = chunk;
    while (rest) {
      const marker = pasting ? PASTE_END : PASTE_START;
      const at = rest.indexOf(marker);
      const part = at < 0 ? rest : rest.slice(0, at);
      if (!pasting) {
        for (const match of part.matchAll(EVENT)) {
          const event = match[1] === undefined ? { key: KEY_NAMES[match[0]] ?? match[0] } : mouseEvent(match);
          if (event) events.push(event);
        }
      }
      if (at < 0) break;
      pasting = !pasting;
      rest = rest.slice(at + marker.length);
    }
    return events;
  };
}
