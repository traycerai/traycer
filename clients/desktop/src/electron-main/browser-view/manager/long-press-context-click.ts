import type { BrowserCdpResult } from "@traycer/protocol/host/browser/cdp-contracts";
import type { BrowserCdpInputCommand } from "./browser-view-agent-focus";

/**
 * The right click a long press opens its menu with. Both halves carry the
 * reset count read before the press, so a reset between them refuses the
 * release, and a press that was not delivered is followed by no release.
 */
export async function dispatchLongPressContextClick(
  dispatch: (
    command: BrowserCdpInputCommand,
    issuedAt: number,
  ) => Promise<BrowserCdpResult>,
  issuedAt: number,
  clientX: number,
  clientY: number,
): Promise<void> {
  const click = {
    kind: "cdpDispatchPointerEvent",
    frameDocument: null,
    x: clientX,
    y: clientY,
    button: "right",
    clickCount: 1,
    deltaX: null,
    deltaY: null,
    modifiers: 0,
  } as const;
  const pressed = await dispatch(
    { ...click, type: "mousePressed", buttons: 2 },
    issuedAt,
  );
  if (!pressed.ok) return;
  await dispatch({ ...click, type: "mouseReleased", buttons: 0 }, issuedAt);
}
