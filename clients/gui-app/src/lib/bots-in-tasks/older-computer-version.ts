import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { getClientAppVersion } from "@/lib/app-version";
import {
  hostAppVersionFromDirectoryEntry,
  hostIsBehindClient,
} from "@/lib/host/version-skew-copy";

/**
 * Whether the host directory says `hostId` runs an older Traycer than this
 * app: the version it last reported, which the directory keeps while it is
 * offline or before this app has reached it. `false` while that says
 * nothing: a computer that is not this account's (a teammate's) has no row,
 * and a row with no version proves nothing.
 *
 * The handshake test (`hostRunsOlderTraycer`) speaks only for a computer this
 * app reached in this run; this one speaks for the rest, from what the
 * directory already holds.
 */
export function useHostReportsOlderTraycer(hostId: string | null): boolean {
  const entry = useHostDirectoryEntry(hostId);
  return hostIsBehindClient({
    hostAppVersion: hostAppVersionFromDirectoryEntry(entry),
    clientAppVersion: getClientAppVersion(),
  });
}
