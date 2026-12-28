import { app, nativeTheme, session } from "electron";
import type { AccessibilityThemeSnapshot } from "../../ipc-contracts/platform-types";
import { log } from "./logger";

let gpuInfoReady = false;

/** Install before ready so the first GPU report cannot precede the listener. */
export function installAccessibilityThemeForwarder(
  onUpdate: (snapshot: Required<AccessibilityThemeSnapshot>) => void,
): void {
  let last: AccessibilityThemeSnapshot | null = null;
  const emit = (): void => {
    const next = readAccessibilityTheme();
    if (
      last !== null &&
      last.softwareCompositing === next.softwareCompositing &&
      last.prefersReducedTransparency === next.prefersReducedTransparency &&
      last.shouldUseHighContrastColors === next.shouldUseHighContrastColors &&
      last.shouldUseDarkColors === next.shouldUseDarkColors &&
      last.shouldUseInvertedColorScheme === next.shouldUseInvertedColorScheme
    ) {
      return;
    }
    last = next;
    onUpdate(next);
  };
  app.on("gpu-info-update", () => {
    gpuInfoReady = true;
    if (app.isReady()) emit();
  });
  app.once("ready", () => nativeTheme.on("updated", emit));
}

export function readAccessibilityTheme(): Required<AccessibilityThemeSnapshot> {
  return {
    // Before gpu-info-update even an accelerated window can report disabled_software.
    softwareCompositing:
      gpuInfoReady &&
      app.getGPUFeatureStatus().gpu_compositing === "disabled_software" &&
      app.isHardwareAccelerationEnabled() === false,
    prefersReducedTransparency: nativeTheme.prefersReducedTransparency,
    shouldUseHighContrastColors: nativeTheme.shouldUseHighContrastColors,
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    shouldUseInvertedColorScheme: nativeTheme.shouldUseInvertedColorScheme,
  };
}

/**
 * Logs every download initiated by any session. `autoUpdater` already
 * self-reports its progress; this catches everything else (drag-dropped
 * URLs, runaway `<a download>` from a renderer bug, etc.). Logged at
 * info level - flip to warn if it becomes noisy.
 */
export function installDownloadObserver(): void {
  session.defaultSession.on("will-download", (_event, item, webContents) => {
    log.info("[downloads] will-download", {
      url: item.getURL(),
      filename: item.getFilename(),
      mimeType: item.getMimeType(),
      totalBytes: item.getTotalBytes(),
      initiatedBy: webContents.getURL(),
    });
    item.on("done", (_doneEvent, state) => {
      log.info("[downloads] done", {
        url: item.getURL(),
        state,
        receivedBytes: item.getReceivedBytes(),
      });
    });
  });
}
