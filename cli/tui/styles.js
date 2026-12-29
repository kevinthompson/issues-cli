// The styles the TUI draws text with, each a function from text to the text between its escape codes.
export const RESET = "\x1b[0m";
export const style = (code) => (text) => `\x1b[${code}m${text}${RESET}`;

export const normal = (text) => text;
export const bold = style("1");
export const dim = style("2");
export const underlined = style("4");
export const red = style("31");
export const green = style("32");
export const yellow = style("33");
export const blue = style("34");
export const magenta = style("35");
export const cyan = style("36");

export const both = (outer, inner) => (text) => outer(inner(text));
