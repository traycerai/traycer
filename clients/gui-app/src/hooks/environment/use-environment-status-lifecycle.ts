import { useEffect, useMemo } from "react";
import {
  replaceEqualDeep,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useHostQuery,
  type UseHostQueryOptions,
} from "@/hooks/host/use-host-query";

import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentHostSummaries } from "@traycer-clients/shared/environment/configuration-hosts";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  environmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { hostListKeyIdentity } from "@/hooks/environment/environment-host-list-key";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { subscribeToQueryFamily } from "@/lib/query/subscribe-to-query-family";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";

const METHOD = "environment.status";
const LIST_METHOD = "environment.list";
const HOST_LIST_METHOD = "environment.host.list";

interface StatusReadFacts {
  owner: string | null | undefined;
  placement: string | null | undefined;
  attemptedEntry: HostDirectoryEntry | null;
}

// The cache entry is the owner shared by all surfaces reading this host.
// Its observations live exactly as long as the cached answer.
const readFacts = new WeakMap<Query, StatusReadFacts>();

function ownerOf(
  entry: HostDirectoryEntry | null,
  listed: HostListItem | undefined,
): string | null | undefined {
  if (entry === null && listed === undefined) return undefined;
  const owner = listed?.owner ?? entry?.owner;
  if (owner === undefined || owner === null) return null;
  return JSON.stringify([owner.kind, owner.id]);
}

function knownFactChanged(
  previous: string | null | undefined,
  next: string | null | undefined,
): boolean {
  return previous !== undefined && next !== undefined && previous !== next;
}

/** The environment's host lists that have answered, the later answer first. */
function answeredHostLists(
  queryClient: QueryClient,
  environmentId: string,
  viewerId: string,
): ReadonlyArray<EnvironmentHostSummaries["hosts"]> {
  return (["listed", "left-out"] as const)
    .map((idleSandboxes) =>
      queryClient.getQueryState<EnvironmentHostSummaries>(
        environmentCloudQuery(
          HOST_LIST_METHOD,
          { environmentId },
          viewerId,
          hostListKeyIdentity(idleSandboxes),
        ).queryKey,
      ),
    )
    .flatMap((list) =>
      list?.status === "success" && list.data !== undefined
        ? [{ at: list.dataUpdatedAt, hosts: list.data.hosts }]
        : [],
    )
    .sort((one, other) => other.at - one.at)
    .map(({ hosts }) => hosts);
}

/** Answers a computer's environment: null in none, undefined while that is unknown. */
function readPlacements(
  queryClient: QueryClient,
  viewerId: string,
): (hostId: string) => string | null | undefined {
  const catalog = queryClient
    .getQueriesData<EnvironmentListResponseV11>({
      queryKey: hostQueryKeys.methodScope(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        LIST_METHOD,
      ),
      predicate: (query) => query.queryKey[4] === viewerId,
    })
    .at(-1)?.[1];

  const byHost = new Map<string, string>();
  const perhapsIdle = new Set<string>();
  let complete = catalog !== undefined;
  for (const { environmentId } of catalog?.environments ?? []) {
    const lists = answeredHostLists(queryClient, environmentId, viewerId);
    const latest = lists.at(0);
    if (latest === undefined) {
      complete = false;
      continue;
    }
    for (const host of latest) {
      byHost.set(host.hostId, environmentId);
    }
    for (const host of lists.at(1) ?? []) {
      if (host.kind === "sandbox") perhapsIdle.add(host.hostId);
    }
  }
  // An unavailable list cannot prove that a computer left an environment, and
  // a sandbox that only one of the two lists carries may be idle.
  return (hostId) =>
    byHost.get(hostId) ??
    (complete && !perhapsIdle.has(hostId) ? null : undefined);
}

function isPlacementQuery(key: readonly unknown[], viewerId: string): boolean {
  return (
    key[1] === ENVIRONMENT_CLOUD_QUERY_SCOPE &&
    key[4] === viewerId &&
    (key[2] === LIST_METHOD || key[2] === HOST_LIST_METHOD)
  );
}

/**
 * Replace a cached status when its subject changes owners or environments.
 * Keep a failed first read parked until the directory offers new evidence.
 */
export function useEnvironmentStatusLifecycle(
  hostIds: readonly string[],
): void {
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const directory = binding?.directory ?? null;
  const auth = binding?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const ids = hostIds.join("\n");
  const subjects = useMemo(() => ids.split("\n").filter(Boolean), [ids]);

  useEffect(() => {
    if (subjects.length === 0) return;
    const cache = queryClient.getQueryCache();
    const registryKey =
      auth === null
        ? authQueryKeys.registeredHostsMissing()
        : authQueryKeys.registeredHosts(auth, viewerId || null);
    const registryHash = queryClient.defaultQueryOptions({
      queryKey: registryKey,
    }).queryHash;
    const subjectsByHash = new Map(
      subjects.map((hostId) => [
        queryClient.defaultQueryOptions({
          queryKey: hostQueryKeys.method<HostRpcRegistry, typeof METHOD>(
            hostId,
            METHOD,
            {},
          ),
        }).queryHash,
        hostId,
      ]),
    );
    const retryUnanswered = (
      query: Query,
      facts: StatusReadFacts,
      entry: HostDirectoryEntry | null,
    ): void => {
      const { state } = query;
      if (
        entry?.transportDialability !== "dialable" ||
        (state.data !== undefined && state.data !== null) ||
        state.status === "pending" ||
        state.fetchStatus !== "idle" ||
        replaceEqualDeep(facts.attemptedEntry, entry) === facts.attemptedEntry
      )
        return;
      facts.attemptedEntry = entry;
      void queryClient.refetchQueries(
        { queryKey: query.queryKey, exact: true, type: "active" },
        { cancelRefetch: false },
      );
    };
    const reconcile = (readPlacement: boolean): void => {
      const registry = queryClient.getQueryData<HostListResponse | null>(
        registryKey,
      );
      const listed = new Map(
        registry?.hosts.map((host) => [host.hostId, host]),
      );
      const placementOf = readPlacement
        ? readPlacements(queryClient, viewerId)
        : null;
      for (const [hash, hostId] of subjectsByHash) {
        const query = cache.get(hash);
        if (query === undefined) continue;
        const entry = directory?.findById(hostId) ?? null;
        const owner = ownerOf(entry, listed.get(hostId));
        const placement = placementOf?.(hostId);
        const previous = readFacts.get(query);
        if (previous === undefined) {
          readFacts.set(query, { owner, placement, attemptedEntry: entry });
          continue;
        }

        const changedSubject =
          knownFactChanged(previous.owner, owner) ||
          knownFactChanged(previous.placement, placement);
        if (owner !== undefined) previous.owner = owner;
        if (placement !== undefined) previous.placement = placement;
        if (changedSubject) {
          previous.attemptedEntry = entry;
          const filters = { queryKey: query.queryKey, exact: true };
          // Discard an in-flight read for the previous subject. Keep the
          // answer on screen until the new read settles.
          void queryClient.cancelQueries(filters);
          void queryClient.invalidateQueries(filters);
        } else {
          retryUnanswered(query, previous, entry);
        }
      }
    };
    const unsubscribeCache = cache.subscribe((event) => {
      if (event.type !== "updated") return;
      if (event.query.queryHash === registryHash) {
        if (event.action.type === "success") reconcile(false);
        return;
      }
      const hostId = subjectsByHash.get(event.query.queryHash);
      if (hostId === undefined) return;
      const query = cache.get(event.query.queryHash);
      if (query === undefined) return;
      const facts = readFacts.get(query);
      if (facts === undefined) return;
      const entry = directory?.findById(hostId) ?? null;
      if (event.action.type === "fetch") facts.attemptedEntry = entry;
      if (event.action.type === "error" || event.action.type === "success") {
        retryUnanswered(query, facts, entry);
      }
    });
    let active = true;
    const unsubscribePlacement = subscribeToQueryFamily(
      queryClient,
      (key) => isPlacementQuery(key, viewerId),
      () => {
        if (active) reconcile(true);
      },
    );
    const subscription = directory?.onChange(() => reconcile(false));
    reconcile(true);
    return () => {
      active = false;
      unsubscribeCache();
      unsubscribePlacement();
      subscription?.dispose();
    };
  }, [auth, directory, queryClient, subjects, viewerId]);
}

/** A scoped reader of the same status held by the registered-computer list. */
export function useEnvironmentStatusQuery(
  hostId: string | null,
  args: Omit<
    UseHostQueryOptions<HostRpcRegistry, typeof METHOD>,
    "method" | "params" | "cacheKeyIdentity"
  >,
): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, typeof METHOD>,
  HostRpcError
> {
  useEnvironmentStatusLifecycle(
    hostId === null || args.options?.enabled === false ? [] : [hostId],
  );
  return useHostQuery<HostRpcRegistry, typeof METHOD>({
    ...args,
    method: METHOD,
    params: {},
    cacheKeyIdentity: undefined,
  });
}
