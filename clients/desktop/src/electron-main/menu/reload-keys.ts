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
 * Runs a View reload item as clicking it in `window`'s live application
 * menu does, while `guest` has the window's keyboard focus: the
 * click reloads the window's focused page, so a key reaching a guest without
 * focus (an agent's) is left to its page. With `inIframe`, only while that
 * focus is in one of the page's iframes. True when it ran.
 */
function runFocusedReloadKey(
  item: ViewReloadItem,
  window: BrowserWindow,
  guest: object,
  inIframe: boolean,
): boolean {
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
 * page's iframes. The main frame answers for its own keys (`runGuestPageKeyReport`);
 * no preload runs below it, so a key there reloads as the menu would.
 */
export function runUnregisteredReloadKey(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
  window: BrowserWindow,
  guest: object,
): boolean {
  const item = unregisteredReloadItemFor(input, platform);
  return item !== undefined && runFocusedReloadKey(item, window, guest, true);
}

/**
 * A report on `GUEST_PAGE_KEY_CHANNEL` that `sender`'s page left a key to the
 * browser, run as its View reload item while `sender` has the focus of
 * `tileWindow(sender)`, the window holding it as a tile's guest. The report
 * comes from the page's process, so it is parsed as untrusted.
 */
export function runGuestPageKeyReport<Sender extends object>(
  report: unknown,
  sender: Sender,
  platform: NodeJS.Platform,
  tileWindow: (sender: Sender) => BrowserWindow | null,
): void {
  const key = browserViewIpcPayload.guestKey.safeParse(report);
  const item = key.success
    ? unregisteredReloadItemFor(key.data, platform)
    : undefined;
  // Ahead of the window lookup: nearly every report is another chord.
  if (item === undefined) return;
  const window = tileWindow(sender);
  if (window !== null) runFocusedReloadKey(item, window, sender, false);
}
