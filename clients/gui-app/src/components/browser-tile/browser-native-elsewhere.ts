import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";

/**
 * Whether Continue here may be offered on `session`: only on a session the
 * person opened. An agent's pages stay on the computer (owner, 8 Dec), and a
 * session with no recorded opener reads as an agent's.
 */
export function offersContinueHere(
  session: Pick<BrowserSessionInfo, "openedBy"> | undefined,
): boolean {
  return session?.openedBy === "user";
}

/** Why a tab open in a desktop app elsewhere is not drawn here; `place` names where. */
export function openNativelyElsewhereSentence(place: string): string {
  return `This tab is open in the Traycer desktop app on ${place}, so it can't be streamed here.`;
}
