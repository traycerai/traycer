import { useState } from "react";
import {
  hostDirectoryEntryEquals,
  hostGrantKey,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

/**
 * The row what is open on a computer stays built on. While the directory
 * withholds the computer, that is the row it last listed for this person:
 * nothing said the work ended, so a chat or a terminal stays. Nothing new is
 * opened from it, because every dial asks the directory to admit the row.
 */
export function useHeldHostEntry(
  entry: HostDirectoryEntry | null,
  userId: string | null,
): HostDirectoryEntry | null {
  const [held, setHeld] = useState({ entry, userId });
  const last = held.entry;
  const current =
    entry?.withheld === true &&
    last !== null &&
    last.withheld !== true &&
    last.hostId === entry.hostId &&
    hostGrantKey(last) === hostGrantKey(entry) &&
    held.userId === userId
      ? last
      : entry;
  // By value: a caller may describe the same row in a new object each render.
  if (!hostDirectoryEntryEquals(last, current) || held.userId !== userId)
    setHeld({ entry: current, userId });
  return current;
}
