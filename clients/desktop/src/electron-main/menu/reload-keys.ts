import {
  Menu,
  webContents,
  type BrowserWindow,
  type WebFrameMain,
} from "electron";
import {
  hostPlatformFromProcessPlatform,
  keyTypesChord,
  type BrowserViewKeyInput,
} from "../browser-view/manager/browser-view-chords";
import { GUEST_PAGE_COVERED_MARK } from "../../ipc-contracts/guest-page-channels";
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

/** An unregistered reload key going to a guest's page. */
interface GuestKey {
  /** The person's own key, not one a DevTools client (an agent) sent. */
  readonly byPerson: boolean;
}

/** Each guest's unregistered reload keys not yet answered for, oldest first. */
const keysToGuest = new WeakMap<object, GuestKey[]>();

/**
 * Answers for every key `guest` was sent since the last answer, `key` among
 * them when given: whether the person typed all of them. A key whose answer
 * was lost leaves its sender behind, and an agent's among them runs nothing.
 */
function answerGuestKeys(guest: object, key: GuestKey | null): boolean {
  const keys = keysToGuest.get(guest) ?? [];
  if (keys.length === 0 || (key !== null && !keys.includes(key))) return false;
  return keys.splice(0).every((sent) => sent.byPerson);
}

/** The frame holding `window`'s keyboard focus, when it is `guest`'s. */
function guestFocusedFrame(
  window: BrowserWindow,
  guest: object,
): WebFrameMain | null {
  const frame = window.webContents.focusedFrame;
  return frame !== null && webContents.fromFrame(frame) === guest
    ? frame
    : null;
}

/**
 * The frame above `frame` whose page's check may cover it too: one whose
 * origin reads the same, which reaches into it. Every opaque origin reads
 * "null", so of two that do, the parent may reach the frame or may not.
 */
function sameOriginParent(frame: WebFrameMain): WebFrameMain | null {
  const parent = frame.parent;
  return parent !== null && parent.origin === frame.origin ? parent : null;
}

/**
 * Run in a page's own world: whether a check covers its document, or a page
 * in another of the tab's frames reaches it, whose script may take a key
 * there that no check hears. A frame reads another's document exactly when
 * that one reads its own; any frame reads every frame's parent and frames.
 */
const KEY_MAY_BE_HEARD = `(() => {
  if (Reflect.has(document, Symbol.for(${JSON.stringify(GUEST_PAGE_COVERED_MARK)}))) {
    return true;
  }
  const reaches = (other) => {
    try {
      // A document of another origin throws on the read.
      void other.document;
      return true;
    } catch {
      return false;
    }
  };
  let top = window;
  while (top.parent !== top) top = top.parent;
  const frames = [top];
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    if (frame !== window && reaches(frame)) return true;
    for (let child = 0; child < frame.length; child += 1) {
      frames.push(frame[child]);
    }
  }
  return false;
})()`;

function runReloadItem(item: ViewReloadItem, window: BrowserWindow): void {
  Menu.getApplicationMenu()
    ?.getMenuItemById(item.command)
    ?.click(undefined, window, window.webContents);
}

/**
 * A key-down going to `guest`'s page, in the window `tileWindow(guest)`
 * holds it in as a tile's guest. A reload key is answered for by its frame's
 * report (`runGuestPageKeyReport`), or, for the person's own key where no
 * check hears it, here: it runs its View reload item. The probe goes to the
 * highest frame above the focused one through parents of one origin that is
 * not opaque, whose page reaches each frame of that origin below it; a frame
 * of an opaque origin is probed itself. No check hears the key when that
 * frame may not run script, which is Chromium's own answer (a frame below
 * one that may not runs none either), or when no check covers its document
 * and no page in another frame reaches it. A frame of an opaque origin whose
 * parent's also reads "null" may be covered by it, so a refusal there
 * reloads nothing.
 */
export function noteGuestReloadKey<Guest extends object>(
  input: BrowserViewKeyInput,
  byPerson: boolean,
  platform: NodeJS.Platform,
  guest: Guest,
  tileWindow: (guest: Guest) => BrowserWindow | null,
): void {
  const item = unregisteredReloadItemFor(input, platform);
  if (item === undefined) return;
  const key: GuestKey = { byPerson };
  const keys = keysToGuest.get(guest) ?? [];
  keys.push(key);
  keysToGuest.set(guest, keys);
  if (!byPerson) return;
  const window = tileWindow(guest);
  const focused = window === null ? null : guestFocusedFrame(window, guest);
  if (window === null || focused === null) return;
  const opaque = focused.origin === "null";
  let highest = focused;
  if (!opaque) {
    for (let up = sameOriginParent(focused); up !== null;) {
      highest = up;
      up = sameOriginParent(up);
    }
  }
  const mayBeHeard = opaque && sameOriginParent(focused) !== null;
  // Honouring the page's script settings: a frame whose document may not
  // run script refuses it.
  void highest
    .executeJavaScript(KEY_MAY_BE_HEARD)
    .catch(() => mayBeHeard)
    .then((heard) => {
      if (heard === true) return;
      // A frame that went away refuses too, and is no one's to reload.
      if (window.isDestroyed() || highest.detached) return;
      if (guestFocusedFrame(window, guest) !== focused) return;
      if (answerGuestKeys(guest, key)) runReloadItem(item, window);
    });
}

/**
 * A report on `GUEST_PAGE_KEY_CHANNEL` from `frame` of `sender`'s page on a
 * key typed there, or in a frame below it that it covers, and whether the page
 * took it. A reload key the person typed that the page left to the browser
 * runs its View reload item, reloading the whole page as Chrome does for a
 * key in an iframe; an agent's is its page's alone. It runs only while the
 * key's frame has the keyboard focus of `tileWindow(sender)`, the window
 * holding `sender` as a tile's guest. The report comes from the page's
 * process, so it is parsed as untrusted, and a report no key of the person's
 * went with runs nothing.
 */
export function runGuestPageKeyReport<Sender extends object>(
  report: unknown,
  sender: Sender,
  frame: Pick<WebFrameMain, "origin"> | null,
  platform: NodeJS.Platform,
  tileWindow: (sender: Sender) => BrowserWindow | null,
): void {
  const parsed = browserViewIpcPayload.guestKeyReport.safeParse(report);
  const item = parsed.success
    ? unregisteredReloadItemFor(parsed.data.key, platform)
    : undefined;
  // Ahead of the window lookup: nearly every report is another chord.
  if (!parsed.success || item === undefined || frame === null) return;
  if (!answerGuestKeys(sender, null) || parsed.data.prevented) return;
  const window = tileWindow(sender);
  if (window === null) return;
  // The key's own frame has the focus: the sender's, or one it covers.
  let owner = guestFocusedFrame(window, sender);
  while (owner !== frame) {
    if (owner === null) return;
    owner = sameOriginParent(owner);
  }
  runReloadItem(item, window);
}
