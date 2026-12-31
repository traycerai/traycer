import { useEffect, useState } from "react";
import type { EpicSyncPillState } from "@/lib/epic-sync-pill-state";
import { LINK_DOWN_ESCALATION_MS } from "@/lib/link-down-escalation";

/**
 * Whether the renderer↔host link has been down long enough to say so.
 *
 * Elapsed time works for local and multiplexed sessions without exposing
 * the transport's private attempt count through every stream client.
 *
 * Takes the RAW derived pill state, never the settled display state: the
 * display settle (`useSyncPillDisplayState`) renames a genuine `synced` to
 * `syncing` until the claim has earned its interval, and this clock treats an
 * unevidenced `syncing` as part of the outage - so the settled state would
 * mask a real recovery that lands (and drops again) inside the hold window.
 *
 * `hasFreshCloudSyncStatus` is the same per-cycle evidence bit the pill
 * derivation itself weighs (input 3), NOT re-derived here: it is reset
 * atomically with the transport reaching `open`, so whenever this hook reads
 * it in a non-link-down state it describes the CURRENT subscription cycle.
 */
export function useLinkDownTooLong(
  state: EpicSyncPillState,
  hasFreshCloudSyncStatus: boolean,
): boolean {
  const isLinkDown = state === "connecting" || state === "reconnecting";
  // A handshake can briefly show connected or syncing without a cloud
  // frame. Keep timing across those retries. Legacy hosts without dirty
  // snapshots can stay connected after recovery, so use fresh cloud
  // evidence to reset the clock. Terminal offline ends retries too.
  const hasRecovered =
    !isLinkDown && (state === "offline" || hasFreshCloudSyncStatus);
  const [escalated, setEscalated] = useState(false);
  // Start on the first down render. Idle connected time without evidence
  // must never count toward a later outage.
  const [inOutage, setInOutage] = useState(false);

  // Render-phase transitions, like the pill's settle hook: the moment the link
  // has genuinely recovered, the escalated copy must not paint even one frame.
  if (isLinkDown && !inOutage) {
    setInOutage(true);
  }
  if (hasRecovered && inOutage) {
    setInOutage(false);
  }
  if (hasRecovered && escalated) {
    setEscalated(false);
  }

  useEffect(() => {
    if (!inOutage) return undefined;
    const timer = setTimeout(() => {
      setEscalated(true);
    }, LINK_DOWN_ESCALATION_MS);
    return () => {
      clearTimeout(timer);
    };
    // Changing labels during one outage must not restart the timer.
  }, [inOutage]);

  return isLinkDown && escalated;
}
