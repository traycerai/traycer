import type { BrowserViewGuestHeldKey } from "@traycer-clients/shared/platform/browser-view";

const MODIFIER_KEYS = new Set(["Control", "Meta", "Shift", "Alt"]);

/**
 * Sends `send` each key-down the person gives this page while holding Ctrl or
 * Cmd, which the page leaves to the browser, as Chrome reads the page's
 * answer before its own shortcuts: a page that calls `preventDefault` keeps
 * the key (a web terminal's reverse search), and any other key is the
 * browser's. Main decides which of them is a menu command.
 *
 * Installed before any page script, so this capture listener on `window`
 * runs first and no page listener can stop it, until a page reopens its
 * document: added again then, it runs after the page's own capture
 * listeners on `window`. The answer is read in a later
 * task: for a key the browser dispatches, microtasks run after each listener,
 * so a microtask would read it before the page's own listeners have run.
 */
export function sendKeysLeftToBrowser(
  target: Pick<Window, "addEventListener" | "setTimeout" | "document"> & {
    readonly MutationObserver: typeof MutationObserver;
  },
  send: (key: BrowserViewGuestHeldKey) => void,
): void {
  const onKeyDown = (event: KeyboardEvent): void => {
    // A page's own synthetic event is not the person's key.
    if (!event.isTrusted || !(event.ctrlKey || event.metaKey)) return;
    // The modifier's own key-down, ahead of each chord.
    if (MODIFIER_KEYS.has(event.key)) return;
    target.setTimeout(() => {
      if (event.defaultPrevented) return;
      send({
        key: event.key,
        code: event.code,
        control: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
        alt: event.altKey,
        isAutoRepeat: event.repeat,
      });
    }, 0);
  };
  // Adding it again while it is still there changes nothing.
  const listen = (): void => {
    target.addEventListener("keydown", onKeyDown, { capture: true });
  };
  listen();
  // A page's `document.open()` erases every listener on its window, this
  // one too, and replaces the document's children, which this observer
  // outlives and hears.
  new target.MutationObserver(listen).observe(target.document, {
    childList: true,
  });
}
