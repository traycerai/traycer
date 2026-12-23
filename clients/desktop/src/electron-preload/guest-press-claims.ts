import { BROWSER_GUEST_REGISTRATION_ATTRIBUTE } from "@traycer-clients/shared/platform/browser-view";
import type { BrowserGuestPressReport } from "../ipc-contracts/browser-guest-press-types";
import { RunnerHostInvoke } from "../ipc-contracts/ipc-channels";
import { invokeRunnerHost } from "./runner-host-invoke";

const BUTTONS = ["left", "middle", "right"] as const;

/**
 * While a guest's box changes size, Chromium can hand the person's press on it
 * to this page. Such a press reaches the `<webview>` element, which no press
 * does otherwise. It is stopped before the app acts on it, and main sends it to
 * the guest. What follows from the press belongs to the guest wherever it
 * lands; an app drag let go over a guest stays the app's.
 */
export function claimGuestPresses(): void {
  const claimed = new Set<number>();
  /** The button its `pointerdown` decided on, until its `mousedown` is here. */
  let decided: number | null = null;
  let isTouch = false;

  /** Main waits for an answer to every press it saw, so each gets one. */
  const decide = (event: MouseEvent): void => {
    const button = BUTTONS[event.button];
    if (button === undefined) return;
    const registrationId = guestUnder(event);
    if (registrationId === null) claimed.delete(event.button);
    else claimed.add(event.button);
    report({ button, x: event.clientX, y: event.clientY, registrationId });
  };

  listen("pointerdown", (event) => {
    isTouch = event.pointerType === "touch";
    decided = null;
    if (isTouch) {
      // Its button is the left one too, and main sees no press of a finger's.
      claimed.clear();
      return;
    }
    // The press that moves the keyboard focus for an agent has no button down.
    if (event.buttons === 0) return;
    decide(event);
    decided = event.button;
    // Its default stays: without it no `mousedown` would follow.
    if (claimed.has(event.button)) event.stopImmediatePropagation();
  });
  listen("mousedown", (event) => {
    if (isTouch || event.buttons === 0) return;
    // A button pressed while another is down has no `pointerdown`.
    if (decided !== event.button) decide(event);
    decided = null;
    if (!claimed.has(event.button)) return;
    event.stopImmediatePropagation();
    // The focus comes with the press main sends.
    event.preventDefault();
  });
  for (const type of ["pointerup", "mouseup"] as const) {
    listen(type, (event) => {
      if (claimed.has(event.button)) event.stopImmediatePropagation();
    });
  }
  for (const type of ["click", "auxclick", "dblclick"] as const) {
    listen(type, (event) => {
      // One from the keyboard counts no presses.
      if (event.detail > 0 && claimed.has(event.button))
        event.stopImmediatePropagation();
    });
  }
  listen("contextmenu", (event) => {
    // The keyboard's menu key names the left button, with none down.
    if (!claimed.has(event.button)) return;
    if (event.button === 0 && event.buttons === 0) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  });
}

/**
 * Hears the person's events before the app does. The app's own copies pass: it
 * replays a focus into a tab as a press on its `<webview>`, to close its menus.
 */
function listen<K extends keyof WindowEventMap>(
  type: K,
  onEvent: (event: WindowEventMap[K]) => void,
): void {
  window.addEventListener(
    type,
    (event) => {
      if (event.isTrusted) onEvent(event);
    },
    true,
  );
}

function guestUnder(event: MouseEvent): string | null {
  const { target } = event;
  if (!(target instanceof Element) || target.tagName !== "WEBVIEW") return null;
  return (
    target.parentElement?.getAttribute(BROWSER_GUEST_REGISTRATION_ATTRIBUTE) ??
    null
  );
}

function report(press: BrowserGuestPressReport): void {
  void invokeRunnerHost(
    RunnerHostInvoke.browserViewGuestPressReport,
    press,
  ).catch(() => undefined);
}
