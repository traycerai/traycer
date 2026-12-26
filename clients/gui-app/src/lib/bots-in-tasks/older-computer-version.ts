import { useSyncExternalStore } from "react";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { getClientAppVersion } from "@/lib/app-version";
import { hostHandshakeSaysOlder } from "@/lib/host/older-host";
import {
  hostAppVersionFromDirectoryEntry,
  hostIsBehindClient,
  hostIsNotBehindClient,
} from "@/lib/host/version-skew-copy";

/**
 * Whether `hostId` runs an older Traycer than this app. What the computer
 * answered in this run wins; before it has, the host directory speaks: the
 * version it last reported, which the directory keeps while it is offline and
 * which can lag an update. `false` while neither says anything: a computer
 * that is not this account's (a teammate's) has no row, and a row with no
 * version proves nothing.
 */
export function useHostReportsOlderTraycer(hostId: string | null): boolean {
  const live = useHandshakeSaysOlder(hostId);
  const entry = useHostDirectoryEntry(hostId);
  return (
    live ??
    hostIsBehindClient({
      hostAppVersion: hostAppVersionFromDirectoryEntry(entry),
      clientAppVersion: getClientAppVersion(),
    })
  );
}

/**
 * Whether `hostId` is known to need no update: it answered so in this run, or,
 * before it has answered, the host directory holds a version at least as new
 * as this app's. `false` while neither says anything, as for
 * {@link useHostReportsOlderTraycer}.
 */
export function useHostReportsCurrentTraycer(hostId: string | null): boolean {
  const live = useHandshakeSaysOlder(hostId);
  const entry = useHostDirectoryEntry(hostId);
  if (live !== null) return !live;
  return hostIsNotBehindClient({
    hostAppVersion: hostAppVersionFromDirectoryEntry(entry),
    clientAppVersion: getClientAppVersion(),
  });
}

function useHandshakeSaysOlder(hostId: string | null): boolean | null {
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    hostId === null ? null : hostHandshakeSaysOlder(hostId),
  );
}
