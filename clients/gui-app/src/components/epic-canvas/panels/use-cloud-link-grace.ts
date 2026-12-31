import { useEffect, useState } from "react";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { EpicSyncPillState } from "@/lib/epic-sync-pill-state";

/**
 * How long the host↔cloud link may be down before the pill says so.
 *
 * The provider retries after 1 s. A production probe measured about 7 s
 * from open to synced while the backend authenticated and synchronized.
 * Avoid flashing an outage while the host can replay saved work.
 *
 * The window is a delay on NAMING an outage, never on warning about work at
 * risk; {@link CLOUD_LINK_DOWN_STATES} is where that distinction is drawn and
 * is the part to read before widening this.
 *
 * Deliberately longer than the presence plane's `stream-down` grace and far
 * shorter than `LINK_DOWN_ESCALATION_MS`: the first covers a link whose loss
 * makes the spinners stale, the second is the point where "…ing" stops being
 * honest about a retry that is not converging.
 */
export const CLOUD_LINK_GRACE_MS = 15_000;

/**
 * Every verdict that means "the host↔cloud leg is down" while the GUI↔host
 * transport is open.
 *
 * This is the OUTAGE CLOCK's membership, deliberately wider than the set we
 * are allowed to go quiet for. One physical outage produces several of these
 * in sequence - `reconnecting` while idle, `offlineWithUnsavedChanges` the
 * instant the user types, `offlineWithHostPending` once the host acks - and
 * they are all the same outage. Treating any of them as recovery restarts the
 * clock, which is how a continuously-edited Epic could stay quiet through an
 * outage that never ended.
 */
const CLOUD_LINK_DOWN_STATES: ReadonlySet<EpicSyncPillState> =
  new Set<EpicSyncPillState>([
    "connecting",
    "reconnecting",
    "offlineWithUnsavedChanges",
    "offlineWithHostPending",
    "offlineChangesSavedLocally",
  ]);

/**
 * The members of {@link CLOUD_LINK_DOWN_STATES} that may never be quieted, no
 * matter how young the outage is.
 *
 * Keep instructions that protect work visible immediately.
 *
 * - `offlineWithUnsavedChanges` - "Keep this window open." It is
 *   `deriveEpicSyncPillState`'s divergence arm: renderer-only work still
 *   awaiting the host's ack. An `open` transport proves the socket exists,
 *   never that the host received a frame, so closing the window discards it.
 * - `offlineWithHostPending` - "Pending changes are still being processed on
 *   the host serving this task; keep that host running." The host has acked
 *   everything this replica knows about, so the WINDOW is not the last holder
 *   - but the durability of the host's own flush is unknown, and the
 *   instruction is about the SERVING HOST, which from a phone or a browser
 *   attached to a remote host is not the process showing the pill. Quieting
 *   it invites the one shutdown that can interrupt persistence.
 *
 * Connecting, reconnecting and confirmed local saves can wait because
 * their messages require no protective action.
 */
const NEVER_QUIET_STATES: ReadonlySet<EpicSyncPillState> =
  new Set<EpicSyncPillState>([
    "offlineWithUnsavedChanges",
    "offlineWithHostPending",
  ]);

/** Track the whole cloud outage even while a risk warning is visible. */
export function isCloudLinkDown(
  state: EpicSyncPillState,
  hostTransportStatus: StreamConnectionStatus,
): boolean {
  return hostTransportStatus === "open" && CLOUD_LINK_DOWN_STATES.has(state);
}

/** Whether this frame is one the grace may render as the neutral `syncing`. */
export function isCloudOnlyOutage(
  state: EpicSyncPillState,
  hostTransportStatus: StreamConnectionStatus,
): boolean {
  return (
    isCloudLinkDown(state, hostTransportStatus) &&
    !NEVER_QUIET_STATES.has(state)
  );
}

/**
 * Holds a cloud-only outage back as the neutral `syncing` verdict until it has
 * lasted {@link CLOUD_LINK_GRACE_MS}, then passes the derived verdict through.
 *
 * `syncing` is the honest placeholder: its copy is "Saving changes", it makes
 * no durability claim (that is `synced`'s alone), and it is exactly what the
 * ladder derives for pending work with no cloud evidence.
 *
 * Run the clock with {@link isCloudLinkDown} and decide whether to quiet
 * this frame with {@link isCloudOnlyOutage}. Otherwise each keystroke's
 * unsaved state and acknowledgement could restart the 15 s grace forever.
 * Clear the sustained flag during render when the cloud recovers or the
 * host link drops, so the old warning never flashes on recovery.
 */
export function useCloudLinkGrace(
  derived: EpicSyncPillState,
  hostTransportStatus: StreamConnectionStatus,
): EpicSyncPillState {
  const linkDown = isCloudLinkDown(derived, hostTransportStatus);
  const mayQuiet = isCloudOnlyOutage(derived, hostTransportStatus);
  const [sustained, setSustained] = useState(false);
  if (!linkDown && sustained) {
    setSustained(false);
  }
  useEffect(() => {
    if (!linkDown) return undefined;
    const timer = window.setTimeout(() => {
      setSustained(true);
    }, CLOUD_LINK_GRACE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [linkDown]);
  if (!mayQuiet || sustained) return derived;
  return "syncing";
}
