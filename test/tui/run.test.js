import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../../cli/tui/run.js";

test("a failed command's error is its first line, without the word that introduces it", async () => {
  const script = 'console.error("fatal: not a repository\\nStopping."); process.exit(1)';
  await assert.rejects(run(process.execPath, ["-e", script]), {
    message: "not a repository",
  });
});
