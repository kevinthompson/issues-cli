import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { linearClient, linearKeyPath, saveLinearKey } from "../core/trackers/linear.js";
import { forgetLookups } from "../core/lookups.js";
import { defaults, stubHost } from "./support/host.js";

// Answers Linear's API as it answers a key it accepts, or with 401 for one it refuses.
function stubLinear(t, { accepts }) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, authorization: options.headers.Authorization });
    const body = accepts ? { data: { viewer: { id: "me" } } } : { errors: [{ message: "Authentication required" }] };
    return { status: accepts ? 200 : 401, ok: accepts, text: async () => JSON.stringify(body) };
  });
  return requests;
}

function writeKeyFile(text) {
  mkdirSync(dirname(linearKeyPath()), { recursive: true });
  writeFileSync(linearKeyPath(), text, { mode: 0o644 });
}

const keyFile = () => JSON.parse(readFileSync(linearKeyPath(), "utf8"));
const keyFileMode = () => (statSync(linearKeyPath()).mode & 0o777).toString(8);

beforeEach(() => {
  rmSync(linearKeyPath(), { force: true });
  forgetLookups();
});

describe("saveLinearKey", () => {
  test("asks Linear with the key before saving it", async (t) => {
    const requests = stubLinear(t, { accepts: true });
    await saveLinearKey("lin_api_new");
    assert.deepEqual(
      requests.map(({ authorization }) => authorization),
      ["lin_api_new"],
    );
  });

  test("writes a key Linear accepts to the key file, readable only by the person", async (t) => {
    stubLinear(t, { accepts: true });
    await saveLinearKey("lin_api_new");
    assert.deepEqual(keyFile(), { apiKey: "lin_api_new" });
    assert.equal(keyFileMode(), "600");
  });

  test("keeps the key file's other fields and replaces its key", async (t) => {
    stubLinear(t, { accepts: true });
    writeKeyFile(JSON.stringify({ apiKey: "lin_api_old", note: "kept" }));
    await saveLinearKey("lin_api_new");
    assert.deepEqual(keyFile(), { apiKey: "lin_api_new", note: "kept" });
    assert.equal(keyFileMode(), "600");
  });

  test("replaces a key file that isn't valid JSON", async (t) => {
    stubLinear(t, { accepts: true });
    writeKeyFile("{ not json");
    await saveLinearKey("lin_api_new");
    assert.deepEqual(keyFile(), { apiKey: "lin_api_new" });
  });

  test("saves nothing for a key Linear refuses", async (t) => {
    stubLinear(t, { accepts: false });
    await assert.rejects(saveLinearKey("lin_api_wrong"), /refused this API key/);
    assert.equal(existsSync(linearKeyPath()), false);
  });

  test("leaves the saved key alone when Linear refuses a new one", async (t) => {
    stubLinear(t, { accepts: false });
    writeKeyFile(JSON.stringify({ apiKey: "lin_api_old" }));
    await assert.rejects(saveLinearKey("lin_api_wrong"));
    assert.deepEqual(keyFile(), { apiKey: "lin_api_old" });
  });

  test("makes the saved key the one Linear's client uses at once", async (t) => {
    const requests = stubLinear(t, { accepts: true });
    writeKeyFile(JSON.stringify({ apiKey: "lin_api_old" }));
    await linearClient();
    await saveLinearKey("lin_api_new");
    const linear = await linearClient();
    await linear("query { viewer { id } }");
    assert.equal(requests.at(-1).authorization, "lin_api_new");
  });
});

describe("linearClient", () => {
  const authorizationSent = async (t) => {
    const requests = stubLinear(t, { accepts: true });
    const linear = await linearClient();
    await linear("query { viewer { id } }");
    return requests.at(-1).authorization;
  };

  test("asks Linear with the key in the key file and leaves the file alone", async (t) => {
    writeKeyFile(JSON.stringify({ apiKey: "lin_api_file", note: "kept" }));
    assert.equal(await authorizationSent(t), "lin_api_file");
    assert.deepEqual(keyFile(), { apiKey: "lin_api_file", note: "kept" });
  });

  describe("with LINEAR_API_KEY", () => {
    const setKeyVariable = (t, apiKey) => {
      process.env.LINEAR_API_KEY = apiKey;
      t.after(() => delete process.env.LINEAR_API_KEY);
    };

    test("asks Linear with the variable's key when the key file has none", async (t) => {
      setKeyVariable(t, "lin_api_variable");
      writeKeyFile(JSON.stringify({ note: "kept" }));
      assert.equal(await authorizationSent(t), "lin_api_variable");
      assert.deepEqual(keyFile(), { note: "kept" });
    });

    test("prefers the key file's key to the variable's", async (t) => {
      setKeyVariable(t, "lin_api_variable");
      writeKeyFile(JSON.stringify({ apiKey: "lin_api_file" }));
      assert.equal(await authorizationSent(t), "lin_api_file");
    });

    test("reads the variable from the login shell's profile when the process's environment lacks it", async (t) => {
      writeFileSync(join(process.env.HOME, ".profile"), "export LINEAR_API_KEY=lin_api_profile\n");
      t.after(() => rmSync(join(process.env.HOME, ".profile")));
      assert.equal(await authorizationSent(t), "lin_api_profile");
    });

    test("asks the login shell once until the lookups are forgotten", async (t) => {
      setKeyVariable(t, "lin_api_variable");
      let lookups = 0;
      stubHost(t, {
        exec: async (command, ...rest) => {
          if (command === "sh") lookups++;
          return defaults.exec(command, ...rest);
        },
      });
      await linearClient();
      await linearClient();
      assert.equal(lookups, 1);
    });

    test("reports a key Linear refuses as the one in LINEAR_API_KEY", async (t) => {
      setKeyVariable(t, "lin_api_wrong");
      stubLinear(t, { accepts: false });
      const linear = await linearClient();
      await assert.rejects(linear("query { viewer { id } }"), {
        message: "Linear refused the API key in LINEAR_API_KEY",
      });
    });
  });

  test("reports a missing key in the key file and LINEAR_API_KEY", async () => {
    await assert.rejects(linearClient(), {
      message: "No Linear API key in ~/.config/issues/linear.json or LINEAR_API_KEY",
      fix: /"apiKey".*LINEAR_API_KEY/,
    });
  });

  test("reports a key file that isn't valid JSON", async () => {
    writeKeyFile("{ not json");
    await assert.rejects(linearClient(), {
      message: "Couldn't read the Linear API key from ~/.config/issues/linear.json (it isn't valid JSON)",
    });
  });

  test("reports a key Linear refuses as the one in the key file", async (t) => {
    writeKeyFile(JSON.stringify({ apiKey: "lin_api_wrong" }));
    stubLinear(t, { accepts: false });
    const linear = await linearClient();
    await assert.rejects(linear("query { viewer { id } }"), {
      message: "Linear refused the API key in ~/.config/issues/linear.json",
    });
  });
});
