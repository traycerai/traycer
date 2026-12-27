import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { canServePersonalNotifications } from "@/lib/notifications/notification-computer";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { forgetNotificationIndicators } from "@/lib/notifications/notification-indicator-cache";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  hasReadyRemoteSession,
  poolSessionPresence,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  readHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import {
  hostQueryOptions,
  type HostRequestSpec,
  type UseHostQueriesWithResponseMapOptions,
} from "@/hooks/host/use-host-queries";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { hostDirectoryVerdict } from "@/hooks/agent/host-directory-verdict";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import { isUnknownHost } from "@/lib/host/constants";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { notificationsQueryKeys } from "@/lib/query-keys";
import { NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR } from "@/lib/notifications/notification-feed-mode";
import {
  mergeIndicatorResponses,
  firstSupportedHostError,
} from "@/hooks/notifications/indicator-query-utils";
import {
  indicatorRequests,
  type IndicatorFreshnessMode,
} from "@/hooks/notifications/use-host-notification-indicators-query";
import type { ChatIndicatorHostScope } from "@/lib/notifications/chat-indicator-scopes";

const noIds: readonly string[] = [];
const noOwners: Readonly<Record<string, string>> = {};
const noRequests: readonly IndicatorRequest[] = [];
type IndicatorRequest = HostRequestSpec<
  HostRpcRegistry,
  "host.notifications.indicatorState"
>;
interface SpecInput {
  readonly scope: ChatIndicatorHostScope;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly readiness: ReactiveHostReadiness;
  readonly dead: boolean;
  readonly reachable: boolean;
  readonly asked: boolean;
  readonly requests: readonly IndicatorRequest[];
  readonly userId: string | null;
  readonly enabled: boolean;
  readonly isCloud: boolean;
  readonly freshnessMode: IndicatorFreshnessMode;
}
function usePerHostMemo<Input, Output>(
  items: ReadonlyArray<{ readonly hostId: string; readonly input: Input }>,
  calculate: (input: Input) => Output,
  same: (left: Input, right: Input) => boolean,
  retainEqualOutput: boolean,
): readonly Output[] {
  const [previous, setPrevious] = useState(() => ({
    entries: new Map<string, { input: Input; output: Output }>(),
    outputs: [] as readonly Output[],
  }));
  const entries = new Map<string, { input: Input; output: Output }>();
  const occurrences = new Map<string, number>();
  let changed = previous.entries.size !== items.length;
  const outputs: Output[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const { hostId, input } = items[index];
    const occurrence = occurrences.get(hostId) ?? 0;
    occurrences.set(hostId, occurrence + 1);
    const key = JSON.stringify([hostId, occurrence]);
    const old = previous.entries.get(key);
    const unchanged = old !== undefined && same(old.input, input);
    const output = unchanged ? old.output : calculate(input);
    const entry =
      old !== undefined &&
      (unchanged || (retainEqualOutput && Object.is(old.output, output)))
        ? old
        : { input, output };
    entries.set(key, entry);
    if (entry !== old || entry.output !== previous.outputs[index])
      changed = true;
    outputs.push(entry.output);
  }
  if (!changed) return previous.outputs;
  setPrevious({ entries, outputs });
  return outputs;
}
interface OwnerSlice {
  readonly chatIds: readonly string[];
  readonly owners: Readonly<Record<string, string>>;
  readonly isCloud: boolean;
  readonly asked: boolean;
}
function sameOwnerSlice(left: OwnerSlice, right: OwnerSlice): boolean {
  if (left === right) return true;
  if (
    left.asked !== right.asked ||
    left.isCloud !== right.isCloud ||
    left.chatIds.length !== right.chatIds.length
  ) {
    return false;
  }
  for (let index = 0; index < left.chatIds.length; index += 1) {
    const chatId = left.chatIds[index];
    if (
      chatId !== right.chatIds[index] ||
      Object.hasOwn(left.owners, chatId) !==
        Object.hasOwn(right.owners, chatId) ||
      left.owners[chatId] !== right.owners[chatId]
    ) {
      return false;
    }
  }
  return true;
}
interface HostRequests {
  readonly chatIds: readonly string[];
  readonly requests: readonly IndicatorRequest[];
}
// Every bot surface of a task (its panel, rail, strip summary, tab states and
// workers) mounts a fleet over the same scopes and owner map, which
// `taskChatScopes` and `taskChatEpicIds` already share. Each asked scope's
// owner slice and requests are built once for that chat id list, owner map
// and feed mode, rather than once per surface: a large task has thousands of
// chats.
const ownerSlices = new WeakMap<
  readonly string[],
  WeakMap<Readonly<Record<string, string>>, Map<boolean, OwnerSlice>>
>();
const requestsBySlice = new WeakMap<OwnerSlice, HostRequests>();
function ownerSliceOf(
  chatIds: readonly string[],
  chatEpicIds: Readonly<Record<string, string>> | undefined,
  isCloud: boolean,
): OwnerSlice {
  const ownerMap = chatEpicIds ?? noOwners;
  let byOwners = ownerSlices.get(chatIds);
  if (byOwners === undefined) {
    byOwners = new WeakMap();
    ownerSlices.set(chatIds, byOwners);
  }
  let byMode = byOwners.get(ownerMap);
  if (byMode === undefined) {
    byMode = new Map();
    byOwners.set(ownerMap, byMode);
  }
  const held = byMode.get(isCloud);
  if (held !== undefined) return held;
  const owned: Array<readonly [string, string]> = [];
  for (const chatId of chatIds) {
    if (Object.hasOwn(ownerMap, chatId)) {
      owned.push([chatId, ownerMap[chatId]]);
    }
  }
  const slice: OwnerSlice = {
    chatIds,
    owners: Object.fromEntries(owned),
    isCloud,
    asked: true,
  };
  byMode.set(isCloud, slice);
  return slice;
}
function hostRequestsOf(slice: OwnerSlice): HostRequests {
  if (!slice.asked) {
    return { chatIds: slice.chatIds, requests: noRequests };
  }
  const held = requestsBySlice.get(slice);
  if (held !== undefined) return held;
  const built: HostRequests = {
    chatIds: slice.chatIds,
    requests: indicatorRequests(
      noIds,
      slice.chatIds,
      slice.owners,
      slice.isCloud ? "local" : undefined,
    ).map((params) => ({
      method: "host.notifications.indicatorState" as const,
      params,
    })),
  };
  requestsBySlice.set(slice, built);
  return built;
}
function parseReadinessSnapshot(snapshot: string): ReactiveHostReadiness[] {
  const value: unknown = JSON.parse(snapshot);
  if (!Array.isArray(value)) return [];
  return value.map((item: unknown) => {
    const parts: readonly unknown[] = Array.isArray(item) ? item : [];
    const hostId = typeof parts[0] === "string" ? parts[0] : null;
    const requestContextUserId = typeof parts[1] === "string" ? parts[1] : null;
    const hasRpcEndpoint = parts[2] === true;
    const isReady = parts[3] === true;
    return {
      hostId,
      requestContextUserId,
      isReady,
      hasRpcEndpoint,
      canExecute: parts[4] === true,
    };
  });
}
type Result = UseQueryResult<
  HostNotificationsIndicatorStateResponse,
  HostRpcError
>;
interface FleetHost {
  readonly hostId: string;
  readonly chatIds: readonly string[];
  readonly dead: boolean;
  readonly reachable: boolean;
  /** Whether this host is asked at all. One that is not holds no answer. */
  readonly asked: boolean;
  readonly data: HostNotificationsIndicatorStateResponse;
  readonly hasAnswer: boolean;
  readonly isPending: boolean;
  readonly error: HostRpcError | null;
}
interface CachedHost {
  readonly responses: ReadonlyArray<
    HostNotificationsIndicatorStateResponse | undefined
  >;
  readonly value: FleetHost;
}
function sameFleetHost(a: FleetHost, b: FleetHost): boolean {
  return (
    a.chatIds === b.chatIds &&
    a.dead === b.dead &&
    a.reachable === b.reachable &&
    a.asked === b.asked &&
    a.data === b.data &&
    a.hasAnswer === b.hasAnswer &&
    a.isPending === b.isPending &&
    a.error === b.error
  );
}
// Optimistic observers may bind new callbacks before they commit; the fold reads no callbacks.
function sameResults(left: Result[], right: Result[]): boolean {
  return (
    left.length === right.length &&
    left.every((a, index) => {
      const b = right[index];
      return (
        a.data === b.data &&
        a.error === b.error &&
        a.isFetching === b.isFetching &&
        a.isPending === b.isPending &&
        a.isStale === b.isStale
      );
    })
  );
}

export function useFleetNotificationIndicators(input: {
  readonly scopes: readonly ChatIndicatorHostScope[];
  /** The scoped hosts no request goes to. */
  readonly unaskedHostIds: ReadonlySet<string>;
  readonly chatEpicIds: Readonly<Record<string, string>> | undefined;
  readonly freshnessMode: IndicatorFreshnessMode;
  readonly isCloud: boolean;
  readonly enabled: boolean;
}) {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const active = input.scopes.length > 0;
  const { entries, loading } = useHostDirectoryReading(active);
  const entriesByHost = useMemo(() => {
    const byHost = new Map<string, NonNullable<typeof entries>[number]>();
    for (const entry of entries ?? []) {
      if (!byHost.has(entry.hostId)) byHost.set(entry.hostId, entry);
    }
    return byHost;
  }, [entries]);
  const unaskedHostIds = useMemo(() => {
    if (input.isCloud || readProcessHostRpcTierPlan().pool === null)
      return input.unaskedHostIds;
    const unasked = new Set(input.unaskedHostIds);
    for (const { hostId } of input.scopes) {
      // The list query can still be loading when the requester already
      // knows this computer belongs to a team.
      const entry =
        binding?.hostClient.resolveHostById(hostId) ??
        entriesByHost.get(hostId);
      if (!canServePersonalNotifications(entry)) unasked.add(hostId);
    }
    return unasked;
  }, [
    binding,
    entriesByHost,
    input.isCloud,
    input.scopes,
    input.unaskedHostIds,
  ]);
  // An unasked host's cached answer is dropped, so a later request starts
  // from nothing instead of folding an answer from before the pause.
  useEffect(() => {
    for (const hostId of unaskedHostIds) {
      forgetNotificationIndicators(queryClient, hostId);
    }
  }, [queryClient, unaskedHostIds]);
  const subscribeAuth = useCallback(
    (notify: () => void) =>
      active ? useAuthStore.subscribe(notify) : () => {},
    [active],
  );
  const authSnapshot = useCallback(
    () =>
      active ? (useAuthStore.getState().contextMetadata?.userId ?? null) : null,
    [active],
  );
  const userId = useSyncExternalStore(
    subscribeAuth,
    authSnapshot,
    authSnapshot,
  );
  const subscribeLeases = useCallback(
    (notify: () => void) =>
      active ? useSelectionAuthorityStore.subscribe(notify) : () => {},
    [active],
  );
  const leasesSnapshot = useCallback(
    () =>
      input.scopes
        .map((scope) =>
          useSelectionAuthorityStore
            .getState()
            .leases.find((lease) => lease.hostId === scope.hostId)?.status ===
          "dead"
            ? "1"
            : "0",
        )
        .join(""),
    [input.scopes],
  );
  const deadHosts = useSyncExternalStore(
    subscribeLeases,
    leasesSnapshot,
    leasesSnapshot,
  );
  const clients = usePerHostMemo(
    input.scopes.map((scope) => ({
      hostId: scope.hostId,
      input: { binding, hostId: scope.hostId },
    })),
    (item) => resolveNamedHostClient(item.binding, item.hostId),
    (a, b) => a.binding === b.binding,
    true,
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!active) return () => {};
      const a = subscribeRemoteSessionReadiness(notify);
      const b = poolSessionPresence.subscribe(notify);
      return () => {
        a();
        b();
      };
    },
    [active],
  );
  const subscribeRows = useCallback(
    (notify: () => void) =>
      active ? subscribeAnyHostRowChanged(notify) : () => {},
    [active],
  );
  const readinessSnapshot = useCallback(
    () =>
      JSON.stringify(
        clients.map((client) => {
          const {
            hostId,
            requestContextUserId,
            hasRpcEndpoint,
            isReady,
            canExecute,
          } = readHostReadiness(client);
          return [
            hostId,
            requestContextUserId,
            hasRpcEndpoint,
            isReady,
            canExecute,
          ];
        }),
      ),
    [clients],
  );
  const readiness = useSyncExternalStore(
    subscribeRows,
    readinessSnapshot,
    readinessSnapshot,
  );
  const directoryReadiness = useMemo(
    () => parseReadinessSnapshot(readiness),
    [readiness],
  );
  const directoryKeys = useMemo(
    () =>
      input.scopes.map((scope) => {
        const entry = entriesByHost.get(scope.hostId);
        if (entries === undefined)
          return { key: "undefined", sessionSensitive: false };
        if (entries.length === 0)
          return { key: "empty", sessionSensitive: false };
        if (entry === undefined)
          return { key: "absent", sessionSensitive: false };
        const booting = isLocalHostBootingEntry(entry);
        const unavailability = hostUnavailability(entry);
        return {
          key: `${booting}:${unavailability}`,
          sessionSensitive:
            scope.hostId !== POOL_HOST_ID &&
            !isUnknownHost(scope.hostId) &&
            !booting &&
            unavailability === "offline",
        };
      }),
    [input.scopes, entries, entriesByHost],
  );
  const sessionSnapshot = useCallback(
    () =>
      input.scopes
        .map((scope, index) => {
          const restarting =
            scope.hostId === POOL_HOST_ID &&
            poolSessionPresence.isRestartExpected(scope.hostId);
          const needsSession =
            restarting || directoryKeys[index].sessionSensitive;
          return `${needsSession && hasReadyRemoteSession(scope.hostId) ? "1" : "0"}${restarting ? "1" : "0"}`;
        })
        .join(""),
    [input.scopes, directoryKeys],
  );
  const sessions = useSyncExternalStore(
    subscribe,
    sessionSnapshot,
    sessionSnapshot,
  );
  const verdicts = usePerHostMemo(
    input.scopes.map((scope, index) => {
      const entry = entriesByHost.get(scope.hostId);
      const directoryKey = directoryKeys[index].key;
      return {
        hostId: scope.hostId,
        input: {
          hostId: scope.hostId,
          entry,
          loading,
          directoryKey,
          session: sessions.slice(index * 2, index * 2 + 2),
        },
      };
    }),
    (item) => {
      if (
        item.directoryKey === "absent" &&
        item.hostId !== POOL_HOST_ID &&
        !isUnknownHost(item.hostId)
      ) {
        return false;
      }
      const directory = item.entry === undefined ? [] : [item.entry];
      return (
        hostDirectoryVerdict({
          hostId: item.hostId,
          directory: item.directoryKey === "undefined" ? undefined : directory,
          directoryLoading: item.loading,
          hasReadySession: item.session[0] === "1",
          poolRestartExpected: item.session[1] === "1",
          // Only "reachable" is read here, and this moves no verdict to it.
          listingUnsettled: false,
        }).status === "reachable"
      );
    },
    (a, b) =>
      a.directoryKey === b.directoryKey &&
      a.loading === b.loading &&
      a.session === b.session,
    false,
  );
  const hostInputs = useStableValue(
    directoryReadiness.map((readiness, index) => ({
      readiness,
      reachable: verdicts[index],
    })),
    (left, right) =>
      left.length === right.length &&
      left.every((a, i) => {
        const b = right[i];
        return (
          a.reachable === b.reachable &&
          a.readiness.hostId === b.readiness.hostId &&
          a.readiness.requestContextUserId ===
            b.readiness.requestContextUserId &&
          a.readiness.hasRpcEndpoint === b.readiness.hasRpcEndpoint &&
          a.readiness.isReady === b.readiness.isReady &&
          a.readiness.canExecute === b.readiness.canExecute
        );
      }),
  );
  // The only traversal of the owner map: one read per scoped chat, once per
  // chat id list, map and feed mode across every fleet (`ownerSliceOf`).
  // Nothing downstream holds the map itself, only these per-host slices.
  const requestInputs = useMemo(
    () =>
      input.scopes.map((scope) => {
        const asked = !unaskedHostIds.has(scope.hostId);
        if (!asked) {
          return {
            hostId: scope.hostId,
            input: {
              chatIds: scope.chatIds,
              owners: noOwners,
              isCloud: input.isCloud,
              asked,
            },
          };
        }
        return {
          hostId: scope.hostId,
          input: ownerSliceOf(scope.chatIds, input.chatEpicIds, input.isCloud),
        };
      }),
    [input.scopes, input.chatEpicIds, input.isCloud, unaskedHostIds],
  );
  const requestsByHost = usePerHostMemo(
    requestInputs,
    hostRequestsOf,
    sameOwnerSlice,
    false,
  );
  const specs = usePerHostMemo(
    input.scopes.map((scope, index) => {
      const { readiness, reachable } = hostInputs[index];
      const asked = !unaskedHostIds.has(scope.hostId);
      const item: SpecInput = {
        scope: { hostId: scope.hostId, chatIds: requestsByHost[index].chatIds },
        client: clients[index],
        readiness,
        dead: deadHosts[index] === "1",
        reachable,
        asked,
        requests:
          readiness.hostId === null || !asked
            ? noRequests
            : requestsByHost[index].requests,
        userId,
        enabled: input.enabled,
        isCloud: input.isCloud,
        freshnessMode: input.freshnessMode,
      };
      return { hostId: scope.hostId, input: item };
    }),
    (item) => {
      const {
        scope,
        client,
        readiness,
        dead,
        reachable,
        asked,
        requests,
        userId,
        enabled,
        isCloud,
        freshnessMode,
      } = item;
      const args: UseHostQueriesWithResponseMapOptions<
        HostRpcRegistry,
        "host.notifications.indicatorState",
        HostNotificationsIndicatorStateResponse
      > = {
        client,
        requests,
        cacheKeyIdentity:
          userId === null
            ? undefined
            : notificationsQueryKeys.indicatorIdentity(userId),
        options: {
          notifyOnChangeProps: [
            "data",
            "error",
            "isFetching",
            "isPending",
            "isStale",
          ],
          enabled:
            enabled && scope.chatIds.length > 0 && !dead && userId !== null,
          ...(freshnessMode === "activity"
            ? { staleTime: Infinity, refetchOnMount: "always" as const }
            : {}),
        },
        requiredHostMethodVersion: () =>
          isCloud
            ? {
                method: "host.notifications.indicatorState",
                version: {
                  major: 1,
                  minor: NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR,
                },
              }
            : null,
        mapResponse: ({ response }) => response,
      };
      return { scope, dead, reachable, asked, requests, args, readiness };
    },
    (a, b) =>
      a.scope.chatIds === b.scope.chatIds &&
      a.client === b.client &&
      a.readiness.hostId === b.readiness.hostId &&
      a.readiness.requestContextUserId === b.readiness.requestContextUserId &&
      a.readiness.hasRpcEndpoint === b.readiness.hasRpcEndpoint &&
      a.readiness.isReady === b.readiness.isReady &&
      a.readiness.canExecute === b.readiness.canExecute &&
      a.dead === b.dead &&
      a.reachable === b.reachable &&
      a.asked === b.asked &&
      a.requests === b.requests &&
      a.userId === b.userId &&
      a.enabled === b.enabled &&
      a.isCloud === b.isCloud &&
      a.freshnessMode === b.freshnessMode,
    false,
  );
  const queryGroups = usePerHostMemo(
    specs.map((spec) => ({
      hostId: spec.scope.hostId,
      input: { spec, queryClient },
    })),
    ({ spec, queryClient: client }) =>
      spec.requests.map((request) => {
        // Every fleet requester names its own computer, never no host, so
        // the cloud verdict cannot make one of these computer-needed.
        // Defaulting here stores the request's hash on the options. The
        // observer would otherwise rebuild that hash on every render.
        const options = hostQueryOptions(
          spec.args,
          request,
          { readiness: spec.readiness, servedByCloud: false },
          client,
        );
        return client.defaultQueryOptions(options);
      }),
    (a, b) => a.spec === b.spec && a.queryClient === b.queryClient,
    false,
  );
  const queries = useMemo(() => queryGroups.flat(), [queryGroups]);
  const results = useStableValue(
    useQueries({ queries, subscribed: active }),
    sameResults,
  );
  const [previousHosts, setPreviousHosts] = useState(
    () => new Map<string, CachedHost>(),
  );
  const materialized = useMemo(() => {
    const grouped: FleetHost[] = [];
    const nextHosts = new Map<string, CachedHost>();
    const occurrences = new Map<string, number>();
    let changed = previousHosts.size !== specs.length;
    let offset = 0;
    for (const spec of specs) {
      const occurrence = occurrences.get(spec.scope.hostId) ?? 0;
      occurrences.set(spec.scope.hostId, occurrence + 1);
      const key = JSON.stringify([spec.scope.hostId, occurrence]);
      const count = spec.requests.length;
      const result = results.slice(offset, offset + count);
      offset += count;
      const responses = result.map((row) => row.data);
      const previous = previousHosts.get(key);
      const sameResponses =
        previous !== undefined &&
        previous.responses.length === responses.length &&
        responses.every(
          (response, index) => response === previous.responses[index],
        );
      const data = sameResponses
        ? previous.value.data
        : mergeIndicatorResponses(responses);
      const value: FleetHost = {
        hostId: spec.scope.hostId,
        chatIds: spec.scope.chatIds,
        dead: spec.dead,
        reachable: spec.reachable,
        asked: spec.asked,
        data,
        hasAnswer:
          result.length > 0 &&
          result.every(
            (row) =>
              row.data !== undefined &&
              row.error === null &&
              !row.isFetching &&
              !row.isStale,
          ),
        isPending: result.some((row) => row.isPending),
        error: firstSupportedHostError(result),
      };
      const held = previous?.value;
      const unchanged = held !== undefined && sameFleetHost(held, value);
      const stable = unchanged ? held : value;
      if (!sameResponses || !unchanged) changed = true;
      nextHosts.set(
        key,
        sameResponses && unchanged ? previous : { responses, value: stable },
      );
      grouped.push(stable);
    }
    return { grouped, nextHosts, changed };
  }, [results, specs, previousHosts]);
  if (materialized.changed) setPreviousHosts(materialized.nextHosts);
  return materialized.grouped;
}
