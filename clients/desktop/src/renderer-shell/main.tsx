// The window's first module. It imports nothing that persists: every store
// reads its record when its module loads, so the app is loaded only after
// this window's preferences are open.
import {
  importLegacyLocalStorage,
  installDesktopLandingSends,
  installDesktopUndeliveredSends,
  openDesktopPreferences,
} from "@traycer-clients/gui-app/preferences";

async function start(): Promise<void> {
  // A missing bridge is reported by the app's own bootstrap.
  const bridge = window.runnerHost;
  if (bridge !== undefined && bridge !== null) {
    // Before the app loads: every store reads its record at module load.
    // The drafts and undelivered sends an earlier build kept in Local
    // Storage reach main first, so the open serves them.
    installDesktopUndeliveredSends(bridge.undeliveredSends);
    installDesktopLandingSends(bridge.landingSends);
    await importLegacyLocalStorage(bridge.desktopState, window.localStorage);
    await openDesktopPreferences(bridge.desktopState);
  }
  const app = await import("./renderer-app");
  app.bootstrap();
}

void start();
