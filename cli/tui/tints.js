// The background tints the list uses, picked from the terminal's own background: light ones on a light background and
// dark ones on a dark one. Terminals without 24-bit color misread its codes, so the tints come from the 256 colors.
const DARK_YELLOW = 58;
const LIGHT_YELLOW = 229;
const BLACKEST_GRAY = 232;
const WHITE_STEP = 24;
const HEADING_STEPS = 2;
const SELECTION_STEPS = 4;

const BACKGROUND_COLOR = /^rgba?:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})/i;

// How bright a color a terminal reports is, from 0 to 1, or null for one it can't read. Each of the color's parts has
// one to four hexadecimal digits.
export function brightnessOf(reportedColor) {
  const parts = reportedColor.match(BACKGROUND_COLOR)?.slice(1);
  if (!parts) return null;
  const [red, green, blue] = parts.map((digits) => parseInt(digits, 16) / (16 ** digits.length - 1));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function tintsFor(brightness) {
  const isDark = brightness < 0.5;
  const nearestStep = Math.max(0, Math.min(WHITE_STEP, Math.round((brightness * 255 - 8) / 10)));
  const gray = (steps) => `48;5;${BLACKEST_GRAY + nearestStep + (isDark ? steps : -steps)}`;
  return {
    heading: gray(HEADING_STEPS),
    inProgressHeading: `48;5;${isDark ? DARK_YELLOW : LIGHT_YELLOW}`,
    selection: gray(SELECTION_STEPS),
  };
}
