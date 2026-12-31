import { persistKey, STORE_KEYS } from "@/lib/persist";

/**
 * Claim the device's 24-hour layout_snapshot window synchronously before
 * sending. Shared storage lets concurrent windows see the claim. A module
 * flag would count each renderer separately.
 */

const LAYOUT_SNAPSHOT_KEY = persistKey(STORE_KEYS.layoutSnapshot);

const SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Null means no usable timestamp. Zero is valid for clocks starting
 * at the epoch, including test clocks.
 */
function readLastSnapshotAtMs(): number | null {
  try {
    const raw = localStorage.getItem(LAYOUT_SNAPSHOT_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    const value: unknown = Reflect.get(parsed, "lastSnapshotAtMs");
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Claims this device's `layout_snapshot` window for `now`, or refuses.
 *
 * A storage failure on either side refuses rather than sends: the app must
 * never pay for telemetry, and sending on a write it cannot persist would
 * make every launch re-claim the same window instead of the one-per-24h this
 * exists to guarantee.
 */
export function claimLayoutSnapshotWindow(now: number): boolean {
  const lastSnapshotAtMs = readLastSnapshotAtMs();
  if (
    lastSnapshotAtMs !== null &&
    now - lastSnapshotAtMs < SNAPSHOT_INTERVAL_MS
  ) {
    return false;
  }
  try {
    localStorage.setItem(
      LAYOUT_SNAPSHOT_KEY,
      JSON.stringify({ lastSnapshotAtMs: now }),
    );
  } catch {
    return false;
  }
  return true;
}

/**
 * Claim before sending so concurrent launches can see the claim. Release it
 * only on failure so a rejected payload or failed initialization does not
 * suppress snapshots for a day.
 */
export function releaseLayoutSnapshotWindow(): void {
  try {
    localStorage.removeItem(LAYOUT_SNAPSHOT_KEY);
  } catch {
    // A device that cannot write cannot have claimed one either.
  }
}
