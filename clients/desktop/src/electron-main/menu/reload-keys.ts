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
 * Each guest's unregistered reload keys since its page last reported one,
 * oldest first: true for the person's own.
 */
const keysToGuest = new WeakMap<object, boolean[]>();

/**
 * A key-down going to `guest`'s page: `byPerson` when it is the person's own
 * key, not one a DevTools client (an agent) sent. Only the person's runs a
 * View reload item.
 */
export function noteGuestReloadKey(
  input: BrowserViewKeyInput,
  byPerson: boolean,
  platform: NodeJS.Platform,
  guest: object,
): void {
  if (unregisteredReloadItemFor(input, platform) === undefined) return;
  const keys = keysToGuest.get(guest) ?? [];
  keys.push(byPerson);
  keysToGuest.set(guest, keys);
}

/**
 * A report on `GUEST_PAGE_KEY_CHANNEL` from `frame` of `sender`'s page on a
 * key typed there, and whether the page took it. A reload key the person
 * typed that the page left to the browser runs its View reload item,
 * reloading the whole page as Chrome does for a key in an iframe; an agent's
 * is its page's alone. It runs only while `frame` itself has the keyboard
 * focus of `tileWindow(sender)`, the window holding `sender` as a tile's
 * guest. The report comes from the page's process, so it is parsed as
 * untrusted, and a report no key of the person's went with runs nothing.
 */
export function runGuestPageKeyReport<Sender extends object>(
  report: unknown,
  sender: Sender,
  frame: object | null,
  platform: NodeJS.Platform,
  tileWindow: (sender: Sender) => BrowserWindow | null,
): void {
  const parsed = browserViewIpcPayload.guestKeyReport.safeParse(report);
  const item = parsed.success
    ? unregisteredReloadItemFor(parsed.data.key, platform)
    : undefined;
  // Ahead of the window lookup: nearly every report is another chord.
  if (!parsed.success || item === undefined || frame === null) return;
  // Every key noted since the last report: one whose report was lost leaves
  // its sender behind, and an agent's among them runs nothing.
  const keys = keysToGuest.get(sender)?.splice(0) ?? [];
  if (keys.length === 0 || keys.includes(false) || parsed.data.prevented) {
    return;
  }
  const window = tileWindow(sender);
  if (window === null) return;
  const focused = window.webContents.focusedFrame;
  if (focused !== frame || webContents.fromFrame(focused) !== sender) return;
  Menu.getApplicationMenu()
    ?.getMenuItemById(item.command)
    ?.click(undefined, window, window.webContents);
}
