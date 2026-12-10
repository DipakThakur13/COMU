import { merge } from "./merge.js";

/** The settings every install starts from. */
export const DEFAULTS = {
  server: { host: "localhost", port: 8080, tls: { enabled: false } },
  log: { level: "info", targets: ["stdout"] },
  features: {}
};

/** The app's settings: the defaults, then the settings file, then the environment. Later layers win. */
export function loadConfig(fileLayer, envLayer) {
  return merge(DEFAULTS, fileLayer, envLayer);
}
