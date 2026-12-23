import {
  BROWSER_GUEST_REGISTRATION_ATTRIBUTE,
  type BrowserGuestPressReport,
} from "../ipc-contracts/browser-guest-press-types";
import { RunnerHostInvoke } from "../ipc-contracts/ipc-channels";
import { claimButtonOf, claimPresses, pressedAt } from "./press-claims";
import { invokeRunnerHost } from "./runner-host-invoke";

/**
 * While a guest's box changes size, Chromium can hand the person's press on it
 * to this page. Such a press reaches the `<webview>` element, which no press
 * does otherwise. It is stopped before the app acts on it, and main sends it to
 * the guest. What follows from the press belongs to the guest wherever it
 * lands; an app drag let go over a guest stays the app's.
 */
export function claimGuestPresses(): void {
  claimPresses({
    isClaimed: (event) => {
      const button = claimButtonOf(event);
      if (button === undefined) return false;
      const registrationId = guestUnder(event);
      // Main waits for an answer to every press it saw, so each gets one.
      report({
        button,
        pressedAt: pressedAt(event),
        x: event.clientX,
        y: event.clientY,
        registrationId,
      });
      return registrationId !== null;
    },
    onClaimed: () => undefined,
  });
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
