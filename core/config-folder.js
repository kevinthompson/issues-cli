// The folder ~/.config/issues, which belongs to the issues tools rather than to any one app: the issues CLI and its
// clients share their settings (trackers/setting.js) and context (shared-context.js) through it.
import { home } from "./host.js";

export const configFolder = () => `${home()}/.config/issues`;
