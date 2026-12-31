import type { BrowserCdpResult } from "@traycer/protocol/host/browser/cdp-contracts";
import type { BrowserCdpInputCommand } from "./browser-view-agent-focus";

/**
 * Share the pre-press reset count so an intervening reset blocks release. The
 * refusal callback applies only to the press. Send the release only if
 * the press succeeded, even if the caller would now refuse a new press.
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
