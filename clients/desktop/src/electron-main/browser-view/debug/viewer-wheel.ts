import type { BrowserCdpCommand } from "@traycer/protocol/host/browser/cdp-contracts";

/**
 * A wheel turn made on a picture of the tab. It belongs to the page in that
 * picture, so it goes there until another document is committed. An agent's
 * names no picture and waits for the page that is loading.
 */
export function isViewerWheel(command: BrowserCdpCommand): boolean {
  return (
    command.kind === "cdpDispatchPointerEvent" &&
    command.type === "mouseWheel" &&
    command.frameDocument !== null
  );
}
