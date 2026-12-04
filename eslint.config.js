// ESLint configuration: @eslint/js's recommended rules only, for Node.
import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["node_modules/"] },
  js.configs.recommended,
  { files: ["**/*.js", "**/*.mjs", "bin/issues"], languageOptions: { sourceType: "module", globals: globals.node } },
];
