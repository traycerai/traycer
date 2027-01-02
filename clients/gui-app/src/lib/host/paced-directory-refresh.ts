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

const probedAt = new WeakMap<HostDirectoryService, number>();

/** A speculative miss must never postpone an ordinary refresh. */
export function probeDirectoryPaced(
  directory: HostDirectoryService,
  now: number,
  accept: Parameters<HostDirectoryService["refreshIf"]>[0],
): boolean {
  for (const last of [refreshedAt.get(directory), probedAt.get(directory)]) {
    if (last !== undefined && Math.abs(now - last) < DIRECTORY_REFRESH_PACE_MS)
      return false;
  }
  if (!directory.refreshIf(accept)) return false;
  probedAt.set(directory, now);
  return true;
}
