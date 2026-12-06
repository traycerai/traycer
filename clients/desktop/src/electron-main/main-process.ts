// Must stay the first import, ahead of anything that can open a connection:
// without it a reset loopback connection throws out of Node's HTTP client as
// an uncaught exception (traycerai/traycer#2093), and the main process probes
// the local host over exactly that kind of connection.
import "@traycer-clients/shared/platform/install-socket-tos-guard";
import { app, dialog } from "electron";
import {
  currentDataRootResolution,
  DataRootError,
} from "@traycer/protocol/config/data-root";
import { initLogger, log } from "./app/logger";
import { runDesktopStartup } from "./startup/desktop-startup";

// The boot entry (`main-boot.ts`) has already set this run's identity (app
// name and userData) before loading this bundle; see `runtime-identity.ts`.

// Single-instance lock applies uniformly so deep links and dock relaunches
// target the primary process. With the dev userData split the boot entry
// applies, a `make dev-desktop` shell and a packaged Traycer.app hold
// separate locks.
//
// All boot logic lives in the phased orchestrator (`startup/desktop-startup`):
// pre-ready → on-ready → window (auth-first) → deferred. The desktop performs
// no host/service registration at boot - the CLI owns the host lifecycle
// and the renderer provisions it post-sign-in via the `host ensure` IPC.
const gotLock = app.requestSingleInstanceLock();
const dataRootFailure = gotLock ? unavailableDataRoot() : null;
if (!gotLock) {
  initLogger();
  log.info("[desktop] single-instance lock unavailable - quitting");
  app.quit();
} else if (dataRootFailure !== null) {
  // A selected data folder that cannot be used stops the app before anything
  // derives a Traycer path: no fallback to the default folder, which would
  // start a second, empty installation beside the user's data.
  initLogger();
  log.error("[desktop] data root unavailable - quitting", {
    code: dataRootFailure.code,
  });
  dialog.showErrorBox(
    "Traycer cannot open its data folder",
    `${dataRootFailure.message}\n\nRun \`traycer data status\` in a terminal for details.`,
  );
  app.exit(1);
} else {
  void runDesktopStartup().catch((err) => {
    log.error("[desktop] fatal startup error", err);
  });
}

/**
 * Resolves the Traycer data root once, up front, and returns the failure
 * when the persisted location record cannot be used. Any other error is a
 * defect and propagates.
 */
function unavailableDataRoot(): DataRootError | null {
  try {
    currentDataRootResolution();
    return null;
  } catch (error) {
    if (error instanceof DataRootError) return error;
    throw error;
  }
}
