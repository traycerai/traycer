import { Menu, webContents, type BrowserWindow } from "electron";
import {
  hostPlatformFromProcessPlatform,
  keyTypesChord,
  type BrowserViewKeyInput,
} from "../browser-view/manager/browser-view-chords";
import { browserViewIpcPayload } from "../ipc/browser-view-ipc-payload";
import { viewReloadItems, type ViewReloadItem } from "./menu-builder";

/**
 * The View reload item a key is, when the native menu leaves its key
 * unregistered on `platform`: Ctrl+R off macOS, kept for terminals. Only a
 * guest page that leaves the key to the browser, from any of its frames, or
 * an app page holding a guest's focus, runs it; nowhere else claims the key.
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
 * A report on `GUEST_PAGE_KEY_CHANNEL` that `frame` of `sender`'s page left a
 * key to the browser, run as its View reload item, reloading the whole page
 * as Chrome does for a key in an iframe. It runs only while `frame` itself
 * has the keyboard focus of `tileWindow(sender)`, the window holding `sender`
 * as a tile's guest: a key reaches only the focused frame, so a report from
 * another frame, or for a guest without focus (an agent's key), runs
 * nothing. The report comes from the page's process, so it is parsed as
 * untrusted.
 */
export function runGuestPageKeyReport<Sender extends object>(
  report: unknown,
  sender: Sender,
  frame: object | null,
  platform: NodeJS.Platform,
  tileWindow: (sender: Sender) => BrowserWindow | null,
): void {
  const key = browserViewIpcPayload.guestKey.safeParse(report);
  const item = key.success
    ? unregisteredReloadItemFor(key.data, platform)
    : undefined;
  // Ahead of the window lookup: nearly every report is another chord.
  if (item === undefined || frame === null) return;
  const window = tileWindow(sender);
  if (window === null) return;
  const focused = window.webContents.focusedFrame;
  if (focused !== frame || webContents.fromFrame(focused) !== sender) return;
  Menu.getApplicationMenu()
    ?.getMenuItemById(item.command)
    ?.click(undefined, window, window.webContents);
}
