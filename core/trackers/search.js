// The rule every tracker's search follows: an open issue matches when its title or body contains one of the
// searched words, ignoring words too short to tell issues apart, and the issues containing the most words come first.
/** @typedef {import("./index.js").Issue} Issue */

export const MAX_SEARCH_RESULTS = 20;
const MIN_SEARCHED_WORD_LENGTH = 4;

/**
 * The distinct words of the text a search looks for, in lower case.
 * @param {string[]} words
 */
export function searchedWords(words) {
  const split = words
    .join(" ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  return [...new Set(split.filter((word) => word.length >= MIN_SEARCHED_WORD_LENGTH))];
}

/**
 * The issues containing any of the words, most words first and those with more in the title before others,
 * keeping the tracker's order between equals; at most MAX_SEARCH_RESULTS.
 * @param {Issue[]} issues
 * @param {string[]} words The words searchedWords returns.
 */
export function bestMatches(issues, words) {
  return issues
    .map((issue, index) => {
      const title = issue.title.toLowerCase();
      const text = `${title}\n${(issue.body ?? "").toLowerCase()}`;
      const inText = words.filter((word) => text.includes(word)).length;
      const inTitle = words.filter((word) => title.includes(word)).length;
      return { issue, index, inText, inTitle };
    })
    .filter(({ inText }) => inText > 0)
    .sort((a, b) => b.inText - a.inText || b.inTitle - a.inTitle || a.index - b.index)
    .slice(0, MAX_SEARCH_RESULTS)
    .map(({ issue }) => issue);
}
