// The window's first module. It imports nothing that persists: every store
// reads its record when its module loads, so the app is loaded only after
// this window's preferences are open.
import {
  adoptFoldedDraftSources,
  foldDraftsForDesktopImport,
  installDesktopLandingSends,
  installDesktopUndeliveredSends,
  openDesktopPreferences,
} from "@traycer-clients/gui-app/preferences";

async function start(): Promise<void> {
  // A missing bridge is reported by the app's own bootstrap.
  const bridge = window.runnerHost;
  if (bridge !== undefined && bridge !== null) {
    // Before the app loads: every store reads its record at module load,
    // and the undelivered sends move from Local Storage to main first.
    installDesktopUndeliveredSends(bridge.undeliveredSends);
    installDesktopLandingSends(bridge.landingSends);
    // The drafts' Local Storage records, folded into the routed keys the
    // open imports; their sources go once every draft is the main process's,
    // which can be after the app loads.
    const folded = foldDraftsForDesktopImport(window.localStorage);
    await openDesktopPreferences(bridge.desktopState);
    void adoptFoldedDraftSources(window.localStorage, folded);
  }
  const app = await import("./renderer-app");
  app.bootstrap();
}

void start();
