import { useEffect, useRef } from "react";
import type {
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
} from "@/lib/windows/types";

// Exporting this hook beside a component would disable Fast Refresh for that
// module.
/**
 * Ask at most once per mount if the updater still reports unchecked idle.
 *
 * The launch check is gated by `canCheckForUpdates`, so the updater may still
 * be idle hours later. Read the bridge because the rendered store starts with
 * an indistinguishable idle placeholder until its async snapshot arrives.
 *
 * The ref limits reads to one per mount. Main deduplicates in-flight checks
 * across windows. A silent automatic failure can leave `lastCheckedAt` null,
 * allowing a later mount to retry.
 *
 * Manual intent publishes checking and results to every update surface. Keep
 * this request automatic and fall back to the releases link if either bridge
 * call fails.
 */
export function useUpdateCheckOnBlockingMount(
  bridge: DesktopAppUpdatesBridge | null,
): void {
  const requested = useRef(false);
  useEffect(() => {
    if (bridge === null || requested.current) return;
    requested.current = true;
    let cancelled = false;
    void bridge
      .getSnapshot()
      .then((snapshot) => {
        if (cancelled) return;
        if (!shouldCheckForUpdates(snapshot)) return;
        return bridge.checkForUpdates("automatic").then(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge]);
}

/**
 * Ask only for an unchecked idle snapshot to avoid polling on each mount. Main
 * returns ready and downloading snapshots before querying the feed. Leave
 * available builds alone here too and keep the releases link for builds below
 * the required version.
 */
function shouldCheckForUpdates(snapshot: DesktopAppUpdateSnapshot): boolean {
  if (snapshot.installInFlight) return false;
  return snapshot.status === "idle" && snapshot.lastCheckedAt === null;
}
