import type { BrowserViewViewportPresetId } from "@traycer-clients/shared/platform/browser-view";

// Shared browser surfaces must avoid direct canvas store imports. The tile
// schema re-exports these defaults. See browser-tile-canvas-boundary.test.ts.

/**
 * The address a browser tab opens on, and the one the tile reads as "show the
 * browser start page instead of the page". Both surfaces compare against it.
 */
export const DEFAULT_BROWSER_TILE_URL = "about:blank";

export const DEFAULT_BROWSER_VIEWPORT_PRESET: BrowserViewViewportPresetId =
  "responsive";
