// The folder ~/.config/issues, which belongs to the issues tools rather than to Herdr: the panel, the issues CLI
// and the Claude plugin share their settings (trackers/setting.js) and context (shared-context.js) through it.
import { home } from "./host.js";

export const configFolder = () => `${home()}/.config/issues`;
