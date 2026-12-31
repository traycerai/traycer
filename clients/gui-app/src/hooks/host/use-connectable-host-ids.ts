import { useMemo } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isAdministrableRoute } from "@/components/settings/host-scope/host-scope-model";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";

const EMPTY_ENTRIES: readonly HostDirectoryEntry[] = [];
const EMPTY_HOST_IDS: readonly string[] = [];

export interface ConnectableHosts {
  /**
   * Every host this client can dial RIGHT NOW - the ids for which
   * `HostScopeOption.connectable` would be true.
   */
  readonly hostIds: readonly string[];
  /**
   * The directory has ANSWERED. A disabled query (no host-runtime binding)
   * counts as answered - there is no route to anything, and waiting on a
   * request that will never be made would hold a caller open forever.
   *
   * Separate from an empty `hostIds` because a caller deciding the SHAPE of
   * the fleet must not read "still loading" as "one host": that reading is
   * how a multi-host account silently gets the single-host path.
   */
  readonly resolved: boolean;
}

/**
 * The fleet's shape, asked of the runtime directory alone.
 *
 * Persistent panels can count dialable hosts without mounting a picker,
 * its cloud queries or RunnerHostProvider. Match useHostOptions by using
 * isAdministrableRoute on directory entries. Registry-only hosts have no
 * directory route.
 */
export function useConnectableHostIds(): ConnectableHosts {
  const directory = useHostDirectoryList();
  const entries = directory.data ?? EMPTY_ENTRIES;
  const hostIds = useMemo(
    () => entries.map((entry) => entry.hostId),
    [entries],
  );
  // Subscribed rather than read ambiently, for the reason `useHostOptions`
  // gives: a session dying or appearing under an offline
  // entry has to move this answer, and a cache read frozen in a memo cannot.
  const hasLiveSession = useRemoteSessionsPollReadiness(hostIds);
  const connectableHostIds = useMemo(() => {
    const connectable = entries.flatMap((entry) =>
      isAdministrableRoute(entry, hasLiveSession(entry.hostId))
        ? [entry.hostId]
        : [],
    );
    return connectable.length === 0 ? EMPTY_HOST_IDS : connectable;
  }, [entries, hasLiveSession]);
  return {
    hostIds: connectableHostIds,
    // `isLoading` is `pending && fetching`, which is false for a settled
    // query, for an errored one, and for a disabled one - exactly the three
    // ways "the directory has said what it is going to say" can be true.
    resolved: !directory.isLoading,
  };
}
