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
 * `guest`'s key, run as clicking its View reload item in `window`'s live
 * application menu runs it. The click reloads the window's focused page, so
 * a key reaching a guest without focus (an agent's) is left to its page.
 * True when the key was that item's and ran.
 */
export function runUnregisteredReloadKey(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
  window: BrowserWindow,
  guest: object,
): boolean {
  const item = unregisteredReloadItemFor(input, platform);
  if (item === undefined) return false;
  const frame = window.webContents.focusedFrame;
  if (frame === null || webContents.fromFrame(frame) !== guest) return false;
  Menu.getApplicationMenu()
    ?.getMenuItemById(item.command)
    ?.click(undefined, window, window.webContents);
  return true;
}
