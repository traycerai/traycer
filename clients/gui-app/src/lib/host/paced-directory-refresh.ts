import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { askListing } from "@/lib/perf/remote-connect-marks";

/** The shortest time between two paced reads of one directory. */
export const DIRECTORY_REFRESH_PACE_MS = 2_000;

const refreshedAt = new WeakMap<HostDirectoryService, number>();

/**
 * Refreshes the directory at one pace, however many callers wait for a newer
 * listing. Returns whether this call read it.
 */
export function refreshDirectoryPaced(
  directory: HostDirectoryService,
  now: number,
): boolean {
  const last = refreshedAt.get(directory);
  if (last !== undefined && Math.abs(now - last) < DIRECTORY_REFRESH_PACE_MS)
    return false;
  refreshedAt.set(directory, now);
  void askListing("timer", () => directory.refresh());
  return true;
}
