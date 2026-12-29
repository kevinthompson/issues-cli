import assert from "node:assert/strict";
import { test } from "node:test";
import { createPublisher } from "../../cli/tui/publisher.js";

test("a slow publish finishes before the newest one starts, and those between are skipped", async () => {
  const finished = [];
  const finishers = [];
  const publish = (openIssue) =>
    new Promise((resolve) => finishers.push(() => resolve(finished.push(openIssue?.issueId ?? null))));
  const publisher = createPublisher({ publish, onError: assert.fail });
  for (const issueId of ["#1", "#2", "#3"]) publisher.show({ root: "/web", issueId });
  assert.equal(finishers.length, 1);
  finishers[0]();
  await new Promise(setImmediate);
  finishers[1]();
  await publisher.settled();
  assert.deepEqual(finished, ["#1", "#3"]);
});
