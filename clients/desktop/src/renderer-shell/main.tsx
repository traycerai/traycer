// The window's first module. It imports nothing that persists: every store
// reads its record when its module loads, so the app is loaded only after
// this window's preferences are open.
import {
  importLegacyLocalStorage,
  installDesktopLandingSends,
  installDesktopUndeliveredSends,
  keepStartupKeys,
  openDesktopPreferences,
} from "@traycer-clients/gui-app/preferences";

import {
  logUnhandledRunnerHostRejection,
  restoreRunnerHostErrors,
} from "./restore-runner-host-errors";
import type { DesktopPreloadBridge } from "./desktop-runner-host";
import { fetchStartFiles } from "./fetch-start-files";
import { startWithHostPqSignals } from "./start-with-host-pq-signals";

declare global {
  interface Window {
    readonly runnerHostTransport: DesktopPreloadBridge | undefined;
  }
}

async function start(): Promise<void> {
  // First, so text typed while the app loads reaches the restored chat.
  keepStartupKeys(window);
  window.addEventListener(
    "unhandledrejection",
    logUnhandledRunnerHostRejection,
  );
  // A missing bridge is reported by the app's own bootstrap.
  const transport = window.runnerHostTransport;
  if (transport !== undefined) {
    const bridge = restoreRunnerHostErrors(transport);
    Object.defineProperty(window, "runnerHost", { value: bridge });
    // Before the app loads: every store reads its record at module load.
    // The drafts and undelivered sends an earlier build kept in Local
    // Storage reach main first, so the open serves them.
    installDesktopUndeliveredSends(bridge.undeliveredSends);
    installDesktopLandingSends(bridge.landingSends);
    const legacyImported = importLegacyLocalStorage(
      bridge.desktopState,
      () => window.localStorage,
    );
    // After the first question: main answers both, in the order they came.
    fetchStartFiles(document);
    await legacyImported;
    await openDesktopPreferences(bridge.desktopState);
    performance.mark("startup:preferences-open");
    await startWithHostPqSignals(bridge.platform.hostKeyPin, async () => {
      const app = await import("./renderer-app");
      performance.mark("startup:app-module-ready");
      app.bootstrap();
    });
    return;
  }
  performance.mark("startup:preferences-open");
  const app = await import("./renderer-app");
  performance.mark("startup:app-module-ready");
  app.bootstrap();
}

void start();
