// Loaded with --import before every test file: runs core/ on the test host (test/support/host.js) and gives the
// process a temporary home so neither the tests nor the git they run read or write the person's home folder or git
// configuration. LINEAR_API_KEY is unset with /bin/sh as the login shell, so the person's Linear key never reaches
// a test.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temporaryHome = realpathSync(mkdtempSync(join(tmpdir(), "issues-cli-test-home-")));
process.on("exit", () => rmSync(temporaryHome, { recursive: true, force: true }));

Object.assign(process.env, {
  HOME: temporaryHome,
  SHELL: "/bin/sh",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});
delete process.env.LINEAR_API_KEY;

const { setHost } = await import("../../core/host.js");
const { testHost } = await import("./host.js");
setHost(testHost);
