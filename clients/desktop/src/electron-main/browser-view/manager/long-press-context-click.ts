import type { BrowserCdpResult } from "@traycer/protocol/host/browser/cdp-contracts";
import type { BrowserCdpInputCommand } from "./browser-view-agent-focus";

/**
 * A click the app makes itself: the right one a long press opens its menu with,
 * or the left one for a tap the window's touch kept out. Both halves carry the
 * reset count read before the press, so a reset between them refuses the
 * release, and a press that was not delivered is followed by no release.
 * `refusal` drops the press alone: one that was sent gets its release.
 */
export async function dispatchPageClick(
  dispatch: (
    command: BrowserCdpInputCommand,
    issuedAt: number,
    refusal: () => string | null,
  ) => Promise<BrowserCdpResult>,
  issuedAt: number,
  refusal: () => string | null,
  clientX: number,
  clientY: number,
  button: "left" | "right",
): Promise<void> {
  const click = {
    kind: "cdpDispatchPointerEvent",
    frameDocument: null,
    x: clientX,
    y: clientY,
    button,
    clickCount: 1,
    deltaX: null,
    deltaY: null,
    modifiers: 0,
  } as const;
  const pressed = await dispatch(
    { ...click, type: "mousePressed", buttons: button === "left" ? 1 : 2 },
    issuedAt,
    refusal,
  );
  if (!pressed.ok) return;
  await dispatch(
    { ...click, type: "mouseReleased", buttons: 0 },
    issuedAt,
    () => null,
  );
}
