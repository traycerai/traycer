import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  replaceEqualDeep,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useHostQuery,
  type UseHostQueryOptions,
} from "@/hooks/host/use-host-query";

import { useEnvironmentHostLists } from "@/hooks/bots/use-environment-host-lists-query";
import { ConfigurationHostAnswer } from "@traycer-clients/shared/environment/configuration-hosts";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  environmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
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

/** Settings keeps these placement sources mounted while showing their held answers. */
export function useEnvironmentStatusPlacementLists(enabled: boolean): void {
  const catalog = useEnvironmentListQuery(enabled);
  const environmentIds =
    catalog.data?.environments.map(
      (environment) => environment.environmentId,
    ) ?? [];
  useEnvironmentHostLists(environmentIds, enabled);
}

function readPlacements(
  queryClient: QueryClient,
  viewerId: string,
  directory: HostRuntimeBinding<HostRpcRegistry>["directory"] | null,
): {
  readonly byHost: ReadonlyMap<string, string>;
  readonly complete: boolean;
} {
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
  let complete = catalog !== undefined;
  for (const { environmentId } of catalog?.environments ?? []) {
    const { queryKey } = environmentCloudQuery(
      HOST_LIST_METHOD,
      { environmentId },
      viewerId,
      [],
    );
    const list = queryClient.getQueryState<ConfigurationHostAnswer>(queryKey);
    if (
      list?.status !== "success" ||
      !(list.data instanceof ConfigurationHostAnswer)
    ) {
      complete = false;
      continue;
    }
    const ownHostId = directory?.getLocalHostId() ?? null;
    for (const host of list.data.shown(ownHostId).hosts) {
      byHost.set(host.hostId, environmentId);
    }
  }
  return { byHost, complete };
}

function isPlacementQuery(key: readonly unknown[], viewerId: string): boolean {
  return (
    key[1] === ENVIRONMENT_CLOUD_QUERY_SCOPE &&
    key[4] === viewerId &&
    (key[2] === LIST_METHOD || key[2] === HOST_LIST_METHOD)
  );
}

/** The account lists this computer as the viewer's and every placement list excludes it. */
export function useUnplacedAccountComputer(
  host: HostScopeOption | null,
): HostScopeOption | null {
  const queryClient = useQueryClient();
  const directory = useHostBinding()?.directory ?? null;
  const viewerId = useCloudChatViewerId();
  const owner = host?.item?.owner;
  const hostId =
    host?.registered === true &&
    host.item?.kind === "personal" &&
    owner?.kind === "user" &&
    owner.id === viewerId
      ? host.hostId
      : null;
  const subscribe = useCallback(
    (changed: () => void) => {
      if (hostId === null) return () => undefined;
      const cache = queryClient.getQueryCache();
      return cache.subscribe((event) => {
        const query = cache.get(event.query.queryHash);
        if (query !== undefined && isPlacementQuery(query.queryKey, viewerId))
          changed();
      });
    },
    [hostId, queryClient, viewerId],
  );
  const read = useCallback(() => {
    if (hostId === null) return false;
    const placement = readPlacements(queryClient, viewerId, directory);
    return placement.complete && !placement.byHost.has(hostId);
  }, [directory, hostId, queryClient, viewerId]);
  return useSyncExternalStore(subscribe, read, read) ? host : null;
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
      const placements = readPlacement
        ? readPlacements(queryClient, viewerId, directory)
        : null;
      for (const [hash, hostId] of subjectsByHash) {
        const query = cache.get(hash);
        if (query === undefined) continue;
        const entry = directory?.findById(hostId) ?? null;
        const owner = ownerOf(entry, listed.get(hostId));
        // An unavailable list cannot prove that a computer left an environment.
        const placement =
          placements?.byHost.get(hostId) ??
          (placements?.complete === true ? null : undefined);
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
          const filters = {
            queryKey: query.queryKey,
            exact: true,
            type: "active",
          } as const;
          // Cancel the previous subject's read before clearing the answer.
          // Preserve the counters that Move and Stop use to recognize a new answer.
          void queryClient.cancelQueries({
            queryKey: query.queryKey,
            exact: true,
          });
          query.setState({
            data: undefined,
            dataUpdatedAt: 0,
            error: null,
            status: "pending",
          });
          void queryClient.refetchQueries(filters);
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
      const query = cache.get(event.query.queryHash);
      if (query === undefined) return;
      const { queryKey } = query;
      if (isPlacementQuery(queryKey, viewerId)) {
        if (event.action.type === "success") reconcile(true);
        return;
      }
      const hostId = subjectsByHash.get(event.query.queryHash);
      if (hostId === undefined) return;
      const facts = readFacts.get(query);
      if (facts === undefined) return;
      const entry = directory?.findById(hostId) ?? null;
      if (event.action.type === "fetch") facts.attemptedEntry = entry;
      if (event.action.type === "error" || event.action.type === "success") {
        retryUnanswered(query, facts, entry);
      }
    });
    const subscription = directory?.onChange(() => reconcile(false));
    reconcile(true);
    return () => {
      unsubscribeCache();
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
