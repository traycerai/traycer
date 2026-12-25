import { useEffect, useState } from "react";
import { CLOUD_LINK_GRACE_MS } from "@/components/epic-canvas/panels/use-cloud-link-grace";
import type { EpicSyncPillState } from "@/lib/epic-sync-pill-state";

const CLOUD_UP_STATES: ReadonlySet<EpicSyncPillState> =
  new Set<EpicSyncPillState>([
    "synced",
    "syncing",
    "reloading",
    "hostPending",
    "connected",
  ]);

/**
 * Inbound live-invalidation delay plane: stays quiet for
 * {@link CLOUD_LINK_GRACE_MS} so routine hub reconnects do not flicker amber,
 * and stays silent when the primary sync pill already names a down link.
 */
export function useLiveUpdatesDelayed(
  delayed: boolean,
  pillState: EpicSyncPillState,
): boolean {
  const active = delayed && CLOUD_UP_STATES.has(pillState);
  const [warned, setWarned] = useState(false);
  if (!active && warned) {
    setWarned(false);
  }
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setTimeout(() => {
      setWarned(true);
    }, CLOUD_LINK_GRACE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [active]);
  return active && warned;
}
