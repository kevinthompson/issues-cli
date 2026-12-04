import assert from "node:assert/strict";
import { test } from "node:test";
import { bestMatches, MAX_SEARCH_RESULTS, searchedWords } from "../core/trackers/search.js";

const issue = (id, title, body = "") => ({ id, title, body, status: "todo" });

test("searchedWords keeps each word of 4 or more letters once, in lower case", () => {
  assert.deepEqual(searchedWords(["Write issues", "in the BACKGROUND", "issues"]), ["write", "issues", "background"]);
});

test("bestMatches puts the issues containing the most words first, in the title or the body", () => {
  const issues = [
    issue("A", "Fix a typo"),
    issue("B", "Poll the list", "Runs in the background"),
    issue("C", "Write issues in the background"),
  ];
  const matches = bestMatches(issues, searchedWords(["write", "issues", "background"]));
  assert.deepEqual(
    matches.map((each) => each.id),
    ["C", "B"],
  );
});

test("bestMatches ranks a word in the title above the same word only in the body", () => {
  const issues = [issue("A", "Poll the list", "search the tracker"), issue("B", "Search the tracker")];
  assert.deepEqual(
    bestMatches(issues, ["search"]).map((each) => each.id),
    ["B", "A"],
  );
});

test("bestMatches returns at most MAX_SEARCH_RESULTS issues", () => {
  const issues = Array.from({ length: MAX_SEARCH_RESULTS + 5 }, (_, index) => issue(`I-${index}`, "Search"));
  assert.equal(bestMatches(issues, ["search"]).length, MAX_SEARCH_RESULTS);
});
