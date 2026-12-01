import { vi } from "vitest";
import {
  installRealDraftImages,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";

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
