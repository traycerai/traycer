import { readCssVar, rgbify } from "@/lib/css-color";
import { subscribeResolvedTheme } from "@/lib/theme-applier";

/**
 * Read by the desktop page's own script before the app loads
 * (`desktop/vite.renderer.config.ts`), so the next launch cover is drawn in
 * this window's theme.
 */
const LAUNCH_GROUND_KEY = "traycer-launch-ground";

function saveLaunchGround(): void {
  const ground = readCssVar(document, "--background");
  const ink = readCssVar(document, "--foreground");
  if (ground === "" || ink === "") return;
  try {
    window.localStorage.setItem(
      LAUNCH_GROUND_KEY,
      JSON.stringify([rgbify(ground), rgbify(ink)]),
    );
  } catch {
    // Storage is full: the next launch cover keeps the colours it had.
  }
}

export function installLaunchGroundMemory(): void {
  saveLaunchGround();
  subscribeResolvedTheme(saveLaunchGround);
}
