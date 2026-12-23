export { BROWSER_GUEST_REGISTRATION_ATTRIBUTE } from "@traycer-clients/shared/platform/browser-view";

/**
 * A mouse press the window's own page got, in answer to the one main saw on
 * its way there. `registrationId` names the browser guest whose `<webview>` was
 * on top at that point: the page has let nobody act on that press, and it is
 * the guest's. Null for a press of the page's own.
 */
export interface BrowserGuestPressReport {
  readonly button: "left" | "middle" | "right";
  /** When it was made, in epoch milliseconds. */
  readonly pressedAt: number;
  /** Where it was, in the page's CSS pixels. */
  readonly x: number;
  readonly y: number;
  readonly registrationId: string | null;
}
