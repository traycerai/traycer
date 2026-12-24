"use strict";

/**
 * Whether these command-line arguments are the ones a service definition or
 * Traycer Desktop's own launch agent writes for the long-lived supervisor:
 *
 *   host start --service-label <label> [--adoption-nonce <nonce>] [--launcher-retry]
 *
 * Exact on purpose. Every other spelling, `--help`, a person's own `host
 * start` and a lifecycle probe included, runs the whole CLI, so no option can
 * mean something else here than it does there.
 */
function startsSupervisor(args) {
  if (args[0] !== "host" || args[1] !== "start") return false;
  let at = 2;
  const takesValue = (flag) => {
    if (args[at] !== flag || !isValue(args[at + 1])) return false;
    at += 2;
    return true;
  };
  if (!takesValue("--service-label")) return false;
  takesValue("--adoption-nonce");
  if (args[at] === "--launcher-retry") at += 1;
  return at === args.length;
}

function isValue(arg) {
  return typeof arg === "string" && arg.length > 0 && !arg.startsWith("-");
}

module.exports = { startsSupervisor };
