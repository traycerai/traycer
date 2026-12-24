import { join } from "node:path";
import { config, isDevBuild } from "../../config";
import type { Environment } from "../host/host-paths";

// Single, typed read of the boot-time deployment + layout for the desktop.
// Everything downstream consumes `DesktopConfig` rather than re-deriving.
//
// Backend endpoints come from the source-controlled `config` (packaged apps
// have no shell env). Dev-vs-shipped wiring is derived from
// `config.environment` (via `isDevBuild`) - `environment` is the single
// discriminator, so no env var can flip a shipped app into dev mode and
// behaviour is identical for a given slot whether or not it is packaged.

export interface DesktopConfig {
  // The build's deploy slot (`dev` / `staging` / `production`).
  readonly environment: Environment;
  // True for the dev slot (gates the updater + dev-only menu items).
  readonly isDev: boolean;
  readonly preloadPath: string;
  readonly iconPath: string;
  // The start waits while this is decoded, and the Dock draws at most 128
  // points: 512 pixels wide, not the 1024 of `iconPath`.
  readonly dockIconPath: string;
  readonly authnBaseUrl: string;
}

export function resolveDesktopConfig(): DesktopConfig {
  return {
    // The host slot follows the build's environment (dev / staging /
    // production), so a packaged staging app and a real prod install can run
    // side by side. `make dev-desktop` runs from source → environment "dev".
    environment: config.environment,
    isDev: isDevBuild,
    // Every slot co-locates the preload next to the main bundle:
    // `dist/main/index.js` → `dist/preload/index.js`.
    preloadPath: join(__dirname, "..", "preload", "index.js"),
    iconPath: resolveAppPicturePath("traycer-icon.png"),
    dockIconPath: resolveAppPicturePath("traycer-dock-icon.png"),
    authnBaseUrl: config.authnBaseUrl,
  };
}

function resolveAppPicturePath(fileName: string): string {
  // Shipped: bundled under `<resources>/app`. Dev slot: the bundle runs from
  // `dist/main`, so the workspace picture sits at `../../resources/app`
  // relative to it.
  return isDevBuild
    ? join(__dirname, "..", "..", "resources", "app", fileName)
    : join(process.resourcesPath, "app", fileName);
}
