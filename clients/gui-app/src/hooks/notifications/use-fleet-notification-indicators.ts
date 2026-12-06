import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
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
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((id, index) => id === right[index]))
  );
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
  readonly chatEpicIds: Readonly<Record<string, string>> | undefined;
  readonly freshnessMode: IndicatorFreshnessMode;
  readonly isCloud: boolean;
  readonly enabled: boolean;
}) {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const active = input.scopes.length > 0;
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
  const { entries, loading } = useHostDirectoryReading(active);
  const entriesByHost = useMemo(() => {
    const byHost = new Map<string, NonNullable<typeof entries>[number]>();
    for (const entry of entries ?? []) {
      if (!byHost.has(entry.hostId)) byHost.set(entry.hostId, entry);
    }
    return byHost;
  }, [entries]);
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
          const { hostId, requestContextUserId, hasRpcEndpoint } =
            readHostReadiness(client);
          return [hostId, requestContextUserId, hasRpcEndpoint];
        }),
      ),
    [clients],
  );
  useSyncExternalStore(subscribeRows, readinessSnapshot, readinessSnapshot);
  const directoryReadiness = clients.map((client) => readHostReadiness(client));
  const sessionSnapshot = useCallback(
    () =>
      input.scopes
        .map(
          (scope) =>
            `${hasReadyRemoteSession(scope.hostId) ? "1" : "0"}${scope.hostId === POOL_HOST_ID && poolSessionPresence.isRestartExpected(scope.hostId) ? "1" : "0"}`,
        )
        .join(""),
    [input.scopes],
  );
  const sessions = useSyncExternalStore(
    subscribe,
    sessionSnapshot,
    sessionSnapshot,
  );
  const directoryKeys = useMemo(
    () =>
      input.scopes.map((scope) => {
        const entry = entriesByHost.get(scope.hostId);
        if (entries === undefined) return "undefined";
        if (entries.length === 0) return "empty";
        if (entry === undefined) return "absent";
        return `${isLocalHostBootingEntry(entry)}:${hostUnavailability(entry)}`;
      }),
    [input.scopes, entries, entriesByHost],
  );
  const verdicts = usePerHostMemo(
    input.scopes.map((scope, index) => {
      const entry = entriesByHost.get(scope.hostId);
      const directoryKey = directoryKeys[index];
      return {
        hostId: scope.hostId,
        input: {
          hostId: scope.hostId,
          entries,
          entry,
          loading,
          directoryKey,
          session: sessions.slice(index * 2, index * 2 + 2),
        },
      };
    }),
    (item) =>
      hostDirectoryVerdict({
        hostId: item.hostId,
        directory:
          item.entries === undefined || item.entries.length === 0
            ? item.entries
            : [item.entry ?? item.entries[0]],
        directoryLoading: item.loading,
        hasReadySession: item.session[0] === "1",
        poolRestartExpected: item.session[1] === "1",
      }).status === "reachable",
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
          a.readiness.hasRpcEndpoint === b.readiness.hasRpcEndpoint
        );
      }),
  );
  const requestsByHost = usePerHostMemo(
    input.scopes.map((scope) => ({
      hostId: scope.hostId,
      input: {
        chatIds: scope.chatIds,
        owners: input.chatEpicIds,
        isCloud: input.isCloud,
      },
    })),
    (request) =>
      indicatorRequests(
        noIds,
        request.chatIds,
        request.owners ?? {},
        request.isCloud ? "local" : undefined,
      ).map((params) => ({
        method: "host.notifications.indicatorState" as const,
        params,
      })),
    (a, b) =>
      a.isCloud === b.isCloud &&
      sameIds(a.chatIds, b.chatIds) &&
      (a.owners === b.owners ||
        a.chatIds.every(
          (id) =>
            Object.hasOwn(a.owners ?? {}, id) ===
              Object.hasOwn(b.owners ?? {}, id) &&
            a.owners?.[id] === b.owners?.[id],
        )),
    false,
  );
  const specs = usePerHostMemo(
    input.scopes.map((scope, index) => {
      const { readiness, reachable } = hostInputs[index];
      const item: SpecInput = {
        scope,
        client: clients[index],
        readiness,
        dead: deadHosts[index] === "1",
        reachable,
        requests:
          readiness.hostId === null ? noRequests : requestsByHost[index],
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
      return { scope, dead, reachable, requests, args, readiness };
    },
    (a, b) =>
      sameIds(a.scope.chatIds, b.scope.chatIds) &&
      a.client === b.client &&
      a.readiness.hostId === b.readiness.hostId &&
      a.readiness.requestContextUserId === b.readiness.requestContextUserId &&
      a.readiness.hasRpcEndpoint === b.readiness.hasRpcEndpoint &&
      a.dead === b.dead &&
      a.reachable === b.reachable &&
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
      spec.requests.map((request) =>
        hostQueryOptions(spec.args, request, spec.readiness, client),
      ),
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
