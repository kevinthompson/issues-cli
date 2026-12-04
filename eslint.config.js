// ESLint configuration: @eslint/js's recommended rules only, with each folder given the globals of the environment it runs in.
import js from "@eslint/js";
import globals from "globals";

const shellGlobals = {
  console: "readonly",
  process: "readonly",
  fetch: "readonly",
  window: "readonly",
  localStorage: "readonly",
  sessionStorage: "readonly",
};

export default [
  { ignores: ["node_modules/", "mod/gpui-kit.d.ts", "mod/core.js", "mod/core.d.ts", "claude-plugin/bin/"] },
  js.configs.recommended,
  { files: ["**/*.js", "**/*.mjs", "bin/issues"], languageOptions: { sourceType: "module", globals: globals.node } },
  { files: ["mod/**"], languageOptions: { globals: shellGlobals } },
];
