// lint-staged's configuration, run by scripts/pre-commit: what each kind of staged file is checked and fixed with.
import path from "node:path";

const quoted = (files) => files.map((file) => `'${file}'`).join(" ");

const shellScripts = /^scripts\/(check-shell|pre-commit)$/;

export default {
  "{*.{js,mjs},bin/issues}": (files) => [`eslint --fix ${quoted(files)}`, `prettier --write ${quoted(files)}`],
  "*.{json,md}": (files) => `prettier --write ${quoted(files)}`,
  // A function returning one command runs it once, however many files are staged, so core/ is type-checked once.
  "core/**/*.js": () => "npm run typecheck",
  "**": (files) => {
    const scripts = files.map((file) => path.relative(process.cwd(), file)).filter((file) => shellScripts.test(file));
    return scripts.length > 0 ? `scripts/check-shell ${quoted(scripts)}` : [];
  },
};
