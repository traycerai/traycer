import { Menu, webContents, type BrowserWindow } from "electron";
import {
  hostPlatformFromProcessPlatform,
  keyTypesChord,
  type BrowserViewKeyInput,
} from "../browser-view/manager/browser-view-chords";
import { viewReloadItems, type ViewReloadItem } from "./menu-builder";

/**
 * The View reload item a key is, when the native menu leaves its key
 * unregistered on `platform`: Ctrl+R off macOS, kept for terminals. Only a
 * browser guest's own key path, or an app page holding a guest's focus, runs
 * it; nowhere else claims the key.
 */
export function unregisteredReloadItemFor(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
): ViewReloadItem | undefined {
  const chordPlatform = hostPlatformFromProcessPlatform(platform);
  return viewReloadItems(platform).find(
    (item) =>
      !item.registerAccelerator &&
      keyTypesChord(input, item.chord, chordPlatform),
  );
}

/**
 * Runs `input`'s View reload item as clicking it in `window`'s live
 * application menu does, while `guest` has the window's keyboard focus: the
 * click reloads the window's focused page, so a key reaching a guest without
 * focus (an agent's) is left to its page. With `inIframe`, only while that
 * focus is in one of the page's iframes. True when it ran.
 */
function runFocusedReloadKey(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
  window: BrowserWindow,
  guest: object,
  inIframe: boolean,
): boolean {
  const item = unregisteredReloadItemFor(input, platform);
  if (item === undefined) return false;
  const frame = window.webContents.focusedFrame;
  if (frame === null || webContents.fromFrame(frame) !== guest) return false;
  if (inIframe && frame.parent === null) return false;
  Menu.getApplicationMenu()
    ?.getMenuItemById(item.command)
    ?.click(undefined, window, window.webContents);
  return true;
}

/**
 * `guest`'s key, before its page has it, when it is typed in one of the
 * page's iframes. The main frame answers for its own keys (`runPageLeftKey`);
 * no preload runs below it, so a key there reloads as the menu would.
 */
export function runUnregisteredReloadKey(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
  window: BrowserWindow,
  guest: object,
): boolean {
  return runFocusedReloadKey(input, platform, window, guest, true);
}

/** A key `guest`'s page left to the browser (`GUEST_PAGE_KEY_CHANNEL`). */
export function runPageLeftKey(
  key: BrowserViewKeyInput,
  platform: NodeJS.Platform,
  window: BrowserWindow,
  guest: object,
): void {
  runFocusedReloadKey(key, platform, window, guest, false);
}
