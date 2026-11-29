// The window's first module. It imports nothing that persists: every store
// reads its record when its module loads, so the app is loaded only after
// this window's preferences are open.
import { openDesktopPreferences } from "@traycer-clients/gui-app/preferences";

async function start(): Promise<void> {
  // A missing bridge is reported by the app's own bootstrap.
  const bridge = window.runnerHost;
  if (bridge !== undefined && bridge !== null) {
    await openDesktopPreferences(bridge.desktopState);
  }
  const app = await import("./renderer-app");
  app.bootstrap();
}

void start();
