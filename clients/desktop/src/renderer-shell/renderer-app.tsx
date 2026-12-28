import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  APP_FONT_WAIT_LIMIT_MS,
  TraycerApp,
  hostRpcRegistry,
  initializeWindowLineage,
  installLaunchGroundMemory,
  installTitleBarOverlayThemeSync,
  installWindowReloadDirtyPublisher,
  setArtifactSharingDogfoodEnvironment,
  waitForAppFonts,
} from "@traycer-clients/gui-app";
import * as Sentry from "@sentry/electron/renderer";
import { makeFetchTransport } from "@sentry/browser";
import "./index.css";
import { followSoftwareCompositing } from "./software-compositing";
import {
  DesktopRunnerHost,
  type DesktopPreloadBridge,
} from "./desktop-runner-host";
import { composeDesktopSignInUrl, DESKTOP_REDIRECT_URI } from "./sign-in-url";
import { config } from "../config";
import { rendererSentryOptions } from "./sentry-options";

declare global {
  interface Window {
    readonly runnerHost: DesktopPreloadBridge;
  }
}

/**
 * The app itself, loaded by `main.tsx` once this window's preferences are
 * open: every persisted store it imports reads them at module load.
 */
export function bootstrap(): void {
  const bridge = window.runnerHost;
  if (bridge === undefined || bridge === null) {
    throw new Error(
      "window.runnerHost is not installed - preload failed to execute",
    );
  }
  // Started first so the load runs beside the rest of the start.
  const fontsReady = waitForAppFonts(document.fonts, APP_FONT_WAIT_LIMIT_MS);
  followSoftwareCompositing(bridge.platform.systemPreferences);
  initializeWindowLineage(true);
  installLaunchGroundMemory();
  setArtifactSharingDogfoodEnvironment(config.environment);

  const menu = bridge.menu;
  if (typeof menu.setWindowReloadDirty === "function") {
    installWindowReloadDirtyPublisher((dirty) =>
      menu.setWindowReloadDirty?.(dirty),
    );
  }

  if (bridge.sentryRendererDsn.length > 0) {
    Sentry.init(
      rendererSentryOptions({
        dsn: bridge.sentryRendererDsn,
        environment: config.environment,
        // Use fetch transport so renderer events go directly to the renderer
        // Sentry project (traycer-desktop-renderer), not forwarded to main.
        transport: makeFetchTransport,
      }),
    );
  }

  // Dev builds receive a runtime loopback redirect_uri from main (the
  // `traycer-dev://` scheme is unregistrable for an unpackaged app); staging/
  // prod leave it empty and fall back to the compile-time custom-scheme URI.
  const redirectUri =
    bridge.authRedirectUri.length > 0
      ? bridge.authRedirectUri
      : DESKTOP_REDIRECT_URI;
  const host = new DesktopRunnerHost({
    bridge,
    signInUrl: composeDesktopSignInUrl(redirectUri),
  });

  if (bridge.menu.platform === "win32" || bridge.menu.platform === "linux") {
    const disposeTitleBarThemeSync = installTitleBarOverlayThemeSync(
      bridge.platform.windowEx,
      document,
    );
    window.addEventListener("beforeunload", disposeTitleBarThemeSync, {
      once: true,
    });
  }

  const container = document.getElementById("root");
  if (container === null) {
    throw new Error("#root element not found in index.html");
  }

  void fontsReady.then(() => {
    createRoot(container, {
      onUncaughtError: (error) => {
        menu.setWindowReloadDialogAvailable?.(false);
        window.reportError(error);
      },
    }).render(
      <StrictMode>
        <TraycerApp
          runnerHost={host}
          registry={hostRpcRegistry}
          remoteFetcher={null}
          initialRoute={bridge.initialRoute}
        />
      </StrictMode>,
    );
  });
}
