import { join } from "node:path";
import { vi } from "vitest";
import {
  installRealDraftImages,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import type {
  DesktopStateTestBridge,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";

/**
 * One desktop window's launch through the desktop entry: fold the Local
 * Storage drafts, open the preferences, retire the folded sources. Each call
 * is a fresh module graph, so what the caller imports afterwards loads as
 * that window's, over its served draft records, and its draft images in
 * `images` where not `null`.
 */
export async function launchDesktopDraftWindow(
  main: DesktopStateTestMain,
  windowId: string,
  images: RealDraftImagesMain | null,
): Promise<void> {
  vi.resetModules();
  if (images === null) {
    Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
  } else {
    installRealDraftImages(images, windowId);
  }
  const entry = await import("../../../../preferences");
  const folded = entry.foldDraftsForDesktopImport(window.localStorage);
  await entry.openDesktopPreferences(main.openWindow(windowId));
  await entry.adoptFoldedDraftSources(window.localStorage, folded);
}

/** A window from {@link launchDesktopDraftWindowAttachingLate}. */
export interface LateAttachingDraftWindow {
  readonly bridge: DesktopStateTestBridge;
  /**
   * Answers once the preferences' retried open attached, the record `key`
   * known then.
   */
  readonly attach: (key: string) => Promise<void>;
}

/**
 * {@link launchDesktopDraftWindow} whose opens of the preferences main does
 * not answer until `attach`: the window starts all the same, as the desktop
 * entry does, and its preferences attach on the retry after it, with what
 * the caller mounted meanwhile open. `prepare` sets up its bridge before the
 * window's first open reaches it.
 */
export async function launchDesktopDraftWindowAttachingLate(
  main: DesktopStateTestMain,
  windowId: string,
  prepare: (bridge: DesktopStateTestBridge) => void,
): Promise<LateAttachingDraftWindow> {
  vi.resetModules();
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
  const entry = await import("../../../../preferences");
  const folded = entry.foldDraftsForDesktopImport(window.localStorage);
  const bridge = main.openWindow(windowId);
  prepare(bridge);
  const open = bridge.open.bind(bridge);
  // Every open goes unanswered until `attach`: the retry that attaches is
  // the first after it, whatever the timers did before.
  let answering = false;
  bridge.open = (request) => {
    if (answering) return open(request);
    return Promise.reject(new Error("main did not answer"));
  };
  await entry.openDesktopPreferences(bridge);
  void entry.adoptFoldedDraftSources(window.localStorage, folded);
  const { preferenceStorage } =
    await import("@/lib/persist/preference-storage");
  return {
    bridge,
    attach: async (key) => {
      answering = true;
      // The retry is on a timer, run at once where the caller fakes timers;
      // the record is known once it attaches.
      if (vi.isFakeTimers()) await vi.runOnlyPendingTimersAsync();
      await preferenceStorage.whenServed(key);
    },
  };
}

/**
 * Main's window state over the window file in `directory`, as a launch opens
 * it: loaded, judged by the ledger's clears, and cleared by the next one.
 */
export async function openSavedLandingWindows(
  main: DesktopStateTestMain,
  directory: string,
) {
  const { PerWindowState } =
    await import("../../../../../desktop/src/electron-main/windows/per-window-state");
  const { DesktopStateStore } =
    await import("../../../../../desktop/src/electron-main/windows/desktop-state-store");
  const filePath = join(directory, "desktop-windows.json");
  const disk = new DesktopStateStore({
    filePath,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  await disk.load();
  disk.bindClearFence(main.service);
  const windows = new PerWindowState(disk);
  main.attachSavedLandingWindows(windows);
  return { disk, windows, filePath };
}
