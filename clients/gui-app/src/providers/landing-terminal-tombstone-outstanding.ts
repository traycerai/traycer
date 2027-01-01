import {
  landingTerminalPendingKills,
  useLandingPanelStore,
} from "@/stores/home/landing-panel-store";

/**
 * Filter by kind before matching host and session. A browser ID can collide
 * with a terminal ID and keep a cleared terminal retry alive.
 * Keep this predicate separate for Fast Refresh and direct tests. The drain
 * filters its own dispatch list and reaps stray retries, masking that bug.
 */
export function terminalTombstoneOutstanding(pending: {
  readonly hostId: string;
  readonly sessionId: string;
}): boolean {
  return landingTerminalPendingKills(
    useLandingPanelStore.getState().pendingKills,
  ).some(
    (candidate) =>
      candidate.hostId === pending.hostId &&
      candidate.sessionId === pending.sessionId,
  );
}
