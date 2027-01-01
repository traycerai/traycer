import { useState } from "react";
import { hostDirectoryEntryEquals } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

/**
 * The row what is already open on a computer stays bound to. While the
 * directory withholds the computer, that is the row it last admitted for the
 * same owner, access and person: nothing said the work ended, so a stream, a chat or
 * a terminal goes on. New work never starts from it, because every dial asks
 * the directory to admit the row again.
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
    last.owner?.kind === entry.owner?.kind &&
    last.owner?.id === entry.owner?.id &&
    last.access === entry.access &&
    held.userId === userId
      ? last
      : entry;
  // By value: a caller may describe the same row in a new object each render.
  if (!hostDirectoryEntryEquals(last, current) || held.userId !== userId)
    setHeld({ entry: current, userId });
  return current;
}
