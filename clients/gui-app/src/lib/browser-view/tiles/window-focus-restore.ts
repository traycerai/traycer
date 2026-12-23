/**
 * Tells a focus the browser restores apart from one a person makes.
 *
 * When a window loses focus (another app, a locked phone, another desktop
 * window) its focused element keeps that role, and when the window comes back
 * the browser fires `focus` on that element again. Nobody touched the tile:
 * the tab was already open and has only been watched since. So a browser tile
 * neither takes the page's width nor claims input on that event, nor when its
 * stream reopens onto that same retained focus.
 *
 * The record is not consumed by the first reader: the tile's focus capture
 * and the IME input's own focus handler both see the same event. It ends at
 * the next pointer press or key, which is the person interacting again, and
 * at the next focus change: focus landing on another element, or the recorded
 * element losing it. The browser blurs the focused element before the window
 * itself, so that blur comes before the record and does not end it.
 *
 * A hidden document is the same hand-off. Android's WebView fires no window
 * blur or focus at all when the app is switched away or the phone locks, only
 * `visibilitychange`, so the record is also taken when the document hides.
 */
let focusedAtWindowBlur: EventTarget | null = null;
/**
 * The window left (blurred, or its document hid) and nobody has pressed or
 * typed in it since. Unlike the record above, a focus change does not end it:
 * only a person's input does.
 */
let awayWithoutInput = false;
/** This window loaded, and nobody has pressed or typed in it yet. */
let unusedSinceLoad = true;

// Electron returns focus to the parent document only after the opener's
// webview has been hidden. Carry that focus through one successful link open.
export type BrowserLinkSelection = ((target: string) => void) | null;

let linkRevision = 0;
let linkTarget: string | null = null;

function clearLinkFocus(): void {
  linkRevision++;
  linkTarget = null;
}

/** Only called for a local foreground gesture on the focused guest. */
export function captureBrowserLinkOpener(guest: Element): BrowserLinkSelection {
  clearLinkFocus();
  awayWithoutInput = false;
  unusedSinceLoad = false;
  focusedAtWindowBlur = null;
  const revision = linkRevision;
  return (target) => {
    if (revision !== linkRevision || document.activeElement !== guest) return;
    linkRevision++;
    linkTarget = target;
  };
}

export function browserWindowHasFocus(instanceId: string): boolean {
  return document.hasFocus() || linkTarget === instanceId;
}

export function endBrowserLinkOpening(instanceId: string): void {
  if (linkTarget === instanceId) linkTarget = null;
}

if (typeof window !== "undefined") {
  const leftWindow = (): void => {
    clearLinkFocus();
    focusedAtWindowBlur = document.activeElement;
    awayWithoutInput = true;
  };
  window.addEventListener("blur", (event) => {
    if (event.target === event.currentTarget) leftWindow();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leftWindow();
  });
  const endRestoreWindow = (): void => {
    focusedAtWindowBlur = null;
  };
  const personInput = (): void => {
    clearLinkFocus();
    focusedAtWindowBlur = null;
    awayWithoutInput = false;
    unusedSinceLoad = false;
  };
  window.addEventListener("pointerdown", personInput, true);
  window.addEventListener("keydown", personInput, true);
  window.addEventListener("focusout", endRestoreWindow, true);
  window.addEventListener(
    "focusin",
    (event) => {
      if (event.target !== focusedAtWindowBlur) focusedAtWindowBlur = null;
    },
    true,
  );
}

/**
 * Whether focus on this element is still the one the window handed back: it
 * held focus when the window blurred, and nobody has pressed, typed or moved
 * focus since.
 */
export function isWindowFocusRestore(target: EventTarget | null): boolean {
  return target !== null && target === focusedAtWindowBlur;
}

/**
 * Whether the window has come back from behind another app, a lock or a
 * hidden document with nobody pressing or typing in it since. A tile that
 * becomes active then was not opened by anyone, so it does not take the
 * page's width.
 */
export function isWindowBackWithoutInput(): boolean {
  return awayWithoutInput;
}

/**
 * Whether nobody has pressed or typed in this window since it loaded. The
 * tiles on screen then are the restored layout's, so a page streamed into one
 * keeps the size, zoom and place its last user left. A phone that opens the
 * app is a person opening the page, so only the desktop app asks this.
 */
export function isWindowUnusedSinceLoad(): boolean {
  return unusedSinceLoad;
}
