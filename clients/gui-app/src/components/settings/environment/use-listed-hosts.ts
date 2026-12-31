import { useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { RunningHost } from "@/components/settings/environment/hosts-running-configuration-model";
import {
  statusReadStandsFailed,
  type LiveConfigurationMembership,
} from "@/components/settings/environment/use-hosts-running-configuration";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";

/** A host as a list shows it with a configuration's members. */
export type ListedHost = RunningHost & {
  /** Its own status read failed: it keeps the row its last known environment gave it. */
  readonly statusUnavailable?: boolean;
};

/**
 * A configuration's hosts as a list shows them: its members, and the computer
 * Personal's list names (`unreadListedHostId`) once its own status read has
 * failed. A failed read moves nothing, so that computer keeps its Personal
 * row, marked unavailable, through a Try again of it; while its first read is
 * outstanding it has none.
 */
export function useListedHosts(
  membership: Pick<LiveConfigurationMembership, "hosts" | "unreadListedHostId">,
): readonly ListedHost[] {
  const { hosts, unreadListedHostId } = membership;
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const unread = scope.hosts.find(
    (entry) => entry.hostId === unreadListedHostId,
  );
  const readFailed = useStatusReadStandsFailed(unread?.hostId ?? null);
  return useMemo(
    () =>
      unread === undefined || !readFailed
        ? hosts
        : [
            ...hosts,
            {
              hostId: unread.hostId,
              hostName: unread.name,
              name: unread.name,
              kind: "personal",
              isThisComputer: unread.isLocalMachine,
              statusUnavailable: true,
            },
          ],
    [hosts, unread, readFailed],
  );
}

/**
 * {@link statusReadStandsFailed} as it changes; false for no host.
 *
 * Reads the cache entry and never the host: another observer on a failed read
 * would start it again.
 */
export function useStatusReadStandsFailed(hostId: string | null): boolean {
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(
    hostId === null
      ? null
      : environmentStatusQueryOptions(null, hostId, false).queryKey,
  );
  return useSyncExternalStore(
    subscribe,
    () => hostId !== null && statusReadStandsFailed(queryClient, hostId),
  );
}
