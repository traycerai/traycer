import { app } from "electron";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Environment } from "../../config";
import { log } from "./logger";

// The opt-in for one machine. There is no screen behind it: the machine's
// owner, or an agent acting for them, writes
// `{ "remoteDebuggingPortEnabled": true }` here once. Off by default because
// the port has no password and reaches every page the app hosts. Opting in
// grants nothing new: the same account can already relaunch the app with
// `--remote-debugging-port`, and the user-data folder is owner-only, so other
// accounts cannot write this file.
const PREFERENCE_FILE_NAME = "remote-debugging-port.json";
const ACTIVE_PORT_FILE_NAME = "DevToolsActivePort";
const PORT_SWITCH = "remote-debugging-port";
const PIPE_SWITCH = "remote-debugging-pipe";

function turnedOnOnThisMachine(): boolean {
  let preference: unknown;
  try {
    preference = JSON.parse(
      readFileSync(join(app.getPath("userData"), PREFERENCE_FILE_NAME), "utf8"),
    );
  } catch {
    // No file, or one that cannot be read or parsed: the port stays off.
    return false;
  }
  return (
    typeof preference === "object" &&
    preference !== null &&
    "remoteDebuggingPortEnabled" in preference &&
    preference.remoteDebuggingPortEnabled === true
  );
}

/**
 * Whether this run serves CDP to anything outside the app: a port, from the
 * opt-in or given at launch, or a pipe to the process that launched it.
 */
export function isRemoteDebuggingOn(): boolean {
  return (
    app.commandLine.hasSwitch(PORT_SWITCH) ||
    app.commandLine.hasSwitch(PIPE_SWITCH)
  );
}

/**
 * Must run pre-`whenReady`: Chromium reads the switch when it starts its
 * DevTools server, and a switch appended after ready opens nothing. Port 0
 * lets the system pick a free port, which Chromium binds to 127.0.0.1 and
 * writes to `<userData>/DevToolsActivePort` for an agent to read. That file
 * outlives the app, so after a quit it names a closed port. No
 * `remote-allow-origins`, so a web page cannot attach.
 */
export function applyRemoteDebuggingPortPreference(
  environment: Environment,
): void {
  if (environment !== "staging") return;
  // A port or pipe given at launch (a dev run, a person debugging by hand) is
  // theirs to keep; a second switch would only fight it.
  if (isRemoteDebuggingOn()) return;
  if (!turnedOnOnThisMachine()) return;
  app.commandLine.appendSwitch(PORT_SWITCH, "0");
  log.info(
    "[debugging-port] requested a DevTools port; read it from DevToolsActivePort in the user-data folder",
  );
}

/**
 * The loopback port this run's DevTools server listens on, or `null` when the
 * run opened none (no switch, or a pipe instead of a port).
 *
 * A port named on the switch is the port. Port 0 is read back from
 * `DevToolsActivePort`, which Chromium writes before `ready`; a file left by
 * an earlier run is only read while this run has the switch, and naming a
 * closed port costs nothing, while missing an open one would leave it
 * reachable. The server lives as long as the process, so the answer never
 * changes within a run.
 */
export async function readDevToolsActivePort(): Promise<number | null> {
  if (!app.commandLine.hasSwitch(PORT_SWITCH)) return null;
  const named = parsePort(app.commandLine.getSwitchValue(PORT_SWITCH));
  if (named !== null) return named;
  let text: string;
  try {
    text = await readFile(
      join(app.getPath("userData"), ACTIVE_PORT_FILE_NAME),
      "utf8",
    );
  } catch {
    return null;
  }
  return parsePort(text.split("\n", 1)[0] ?? "");
}

function parsePort(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65_535 ? port : null;
}
