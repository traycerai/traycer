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
 * runs first and no page listener can stop it. The answer is read in a later
 * task: for a key the browser dispatches, microtasks run after each listener,
 * so a microtask would read it before the page's own listeners have run.
 */
export function sendKeysLeftToBrowser(
  target: Pick<Window, "addEventListener" | "setTimeout">,
  send: (key: BrowserViewGuestHeldKey) => void,
): void {
  target.addEventListener(
    "keydown",
    (event) => {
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
    },
    { capture: true },
  );
}
