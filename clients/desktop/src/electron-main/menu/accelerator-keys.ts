import { BrowserWindow, type BaseWindow } from "electron";
import {
  fromAccelerator,
  type ChordString,
} from "@traycer-clients/shared/keybindings/chord-core";
import {
  chordOnPlatform,
  chordTyped,
  hostPlatformFromProcessPlatform,
  type BrowserViewKeyInput,
  type HostPlatform,
} from "../browser-view/manager/browser-view-chords";
import { viewReloadItems, type ViewReloadItem } from "./menu-builder";
import { focusedPageIn } from "./reload-focused-page";

/** An Electron accelerator as `chordTyped` reads a key that types it. */
function acceleratorOnPlatform(
  accelerator: string,
  platform: HostPlatform,
): ChordString | null {
  const chord = fromAccelerator(accelerator);
  return chord === null ? null : chordOnPlatform(chord, platform);
}

/**
 * The View reload item a key is, when that item's accelerator does not run it
 * for the app page's own key (Ctrl+R off macOS): main runs it while the app
 * page holds a guest's focus.
 */
export function heldReloadItemFor(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
): ViewReloadItem | undefined {
  const chordPlatform = hostPlatformFromProcessPlatform(platform);
  const typed = chordTyped(input, chordPlatform);
  return typed === null
    ? undefined
    : viewReloadItems(platform).find(
        (item) =>
          !item.runsForAppPage &&
          acceleratorOnPlatform(item.accelerator, chordPlatform) === typed,
      );
}

/**
 * Each window's keys `notePageKey` saw and not yet answered for: by the chord
 * each types, whether the person sent every one of them. A key its page takes
 * is never answered for, so the next answer for its chord covers it too.
 */
const keysToPages = new WeakMap<object, Map<ChordString, boolean>>();

/**
 * A key-down going to a page in `window`: a tile's, from the person or from a
 * DevTools client (an agent), or the window's own page from a DevTools client.
 * A key the page leaves unconsumed comes back to the window's menu
 * accelerators, which off macOS run only as `acceleratorKeyRuns` allows.
 */
export function notePageKey(
  input: BrowserViewKeyInput,
  byPerson: boolean,
  platform: NodeJS.Platform,
  window: object | null,
): void {
  const chordPlatform = hostPlatformFromProcessPlatform(platform);
  if (window === null || chordPlatform === "darwin") return;
  const chord = chordTyped(input, chordPlatform);
  if (chord === null) return;
  const keys = keysToPages.get(window) ?? new Map<ChordString, boolean>();
  keys.set(chord, (keys.get(chord) ?? true) && byPerson);
  keysToPages.set(window, keys);
}

/**
 * Whether a menu item's `accelerator`, fired in `window`, runs the item. It
 * fires only for a key its page left unconsumed: the app page's, or a tile's.
 * Any key of an agent's for that chord since the last answer, to any of the
 * window's pages, runs nothing, as the key it fired for may be that one.
 * Otherwise, where a tile's page has the focus, it runs for the person's key
 * `notePageKey` saw go there; from the app page it runs when
 * `runsForAppPage`.
 */
export function acceleratorKeyRuns(
  window: BaseWindow | undefined,
  accelerator: string,
  runsForAppPage: boolean,
  platform: NodeJS.Platform,
): boolean {
  const chord = acceleratorOnPlatform(
    accelerator,
    hostPlatformFromProcessPlatform(platform),
  );
  const owner =
    window instanceof BrowserWindow && !window.isDestroyed() ? window : null;
  const keys = owner === null ? undefined : keysToPages.get(owner);
  const byPerson = chord === null ? undefined : keys?.get(chord);
  if (chord !== null) keys?.delete(chord);
  if (byPerson === false) return false;
  const host = owner?.webContents;
  if (
    host !== undefined &&
    !host.isDestroyed() &&
    focusedPageIn(host) !== host
  ) {
    return byPerson === true;
  }
  return runsForAppPage;
}
