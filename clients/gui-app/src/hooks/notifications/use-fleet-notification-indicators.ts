import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useCallback, useMemo, useSyncExternalStore } from "react";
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
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  hostQueryOptions,
  type UseHostQueriesWithResponseMapOptions,
} from "@/hooks/host/use-host-queries";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { hostDirectoryVerdict } from "@/hooks/agent/host-directory-verdict";
import { selectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { notificationsQueryKeys } from "@/lib/query-keys";
import { NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR } from "@/lib/notifications/notification-feed-mode";
import {
  combineIndicatorResults,
  indicatorRequests,
  type IndicatorResult,
} from "@/hooks/notifications/indicator-query-utils";
import type { IndicatorFreshnessMode } from "@/hooks/notifications/use-host-notification-indicators-query";
import type { ChatIndicatorHostScope } from "@/lib/notifications/chat-indicator-scopes";

const noIds: readonly string[] = [];
type Result = UseQueryResult<
  HostNotificationsIndicatorStateResponse,
  HostRpcError
>;
function combineResults(results: Result[]): IndicatorResult[] {
  return results.map(
    ({ data, error, isFetching, isPending, isStale, refetch }) => ({
      data,
      error,
      isFetching,
      isPending,
      isStale,
      refetch,
    }),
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
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const active = input.scopes.length > 0;
  const deadHosts = useStore(
    selectionAuthorityStore,
    useShallow((state) =>
      input.scopes.map(
        (scope) =>
          state.leases.find((lease) => lease.hostId === scope.hostId)
            ?.status === "dead",
      ),
    ),
  );
  const { entries, loading } = useHostDirectoryReading();
  const clients = useMemo(
    () =>
      input.scopes.map((scope) =>
        resolveNamedHostClient(binding, scope.hostId),
      ),
    [binding, input.scopes],
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!active) return () => {};
      const a = subscribeAnyHostRowChanged(notify);
      const b = subscribeRemoteSessionReadiness(notify);
      const c = poolSessionPresence.subscribe(notify);
      return () => {
        a();
        b();
        c();
      };
    },
    [active],
  );
  const readinessSnapshot = useCallback(
    () =>
      input.scopes
        .map((scope, index) => {
          const readiness = readHostReadiness(clients[index]);
          return JSON.stringify([
            readiness.hostId,
            readiness.requestContextUserId,
            readiness.hasRpcEndpoint,
            hostDirectoryVerdict({
              hostId: scope.hostId,
              directory: entries,
              directoryLoading: loading,
              hasReadySession: hasReadyRemoteSession(scope.hostId),
              poolRestartExpected:
                scope.hostId === POOL_HOST_ID &&
                poolSessionPresence.isRestartExpected(scope.hostId),
            }).status === "reachable",
          ]);
        })
        .join("\n"),
    [clients, input.scopes, entries, loading],
  );
  const readinessStamp = useSyncExternalStore(
    subscribe,
    readinessSnapshot,
    readinessSnapshot,
  );
  const requestsByHost = useMemo(
    () =>
      input.scopes.map((scope) =>
        indicatorRequests(
          noIds,
          scope.chatIds,
          input.chatEpicIds ?? {},
          input.isCloud ? "local" : undefined,
        ).map((params) => ({
          method: "host.notifications.indicatorState" as const,
          params,
        })),
      ),
    [input.scopes, input.chatEpicIds, input.isCloud],
  );
  const specs = useMemo(() => {
    void readinessStamp;
    return input.scopes.map((scope, index) => {
      const client = clients[index];
      const readiness = readHostReadiness(client);
      const dead = deadHosts[index];
      const reachable =
        hostDirectoryVerdict({
          hostId: scope.hostId,
          directory: entries,
          directoryLoading: loading,
          hasReadySession: hasReadyRemoteSession(scope.hostId),
          poolRestartExpected:
            scope.hostId === POOL_HOST_ID &&
            poolSessionPresence.isRestartExpected(scope.hostId),
        }).status === "reachable";
      const requests = requestsByHost[index];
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
            input.enabled &&
            scope.chatIds.length > 0 &&
            !dead &&
            userId !== null,
          ...(input.freshnessMode === "activity"
            ? { staleTime: Infinity, refetchOnMount: "always" as const }
            : {}),
        },
        requiredHostMethodVersion: () =>
          input.isCloud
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
    });
  }, [
    input.scopes,
    input.isCloud,
    input.enabled,
    input.freshnessMode,
    clients,
    deadHosts,
    requestsByHost,
    entries,
    loading,
    userId,
    readinessStamp,
  ]);
  const queries = useMemo(
    () =>
      specs.flatMap((spec) =>
        spec.requests.map((request) =>
          hostQueryOptions(spec.args, request, spec.readiness, queryClient),
        ),
      ),
    [specs, queryClient],
  );
  const results = useQueries({ queries, combine: combineResults });
  return useMemo(() => {
    const grouped: Array<{
      readonly hostId: string;
      readonly chatIds: readonly string[];
      readonly dead: boolean;
      readonly reachable: boolean;
      readonly data: HostNotificationsIndicatorStateResponse;
      readonly hasAnswer: boolean;
      readonly isPending: boolean;
      readonly error: HostRpcError | null;
    }> = [];
    let offset = 0;
    for (const spec of specs) {
      const count = spec.requests.length;
      const result = combineIndicatorResults(
        results.slice(offset, offset + count),
      );
      offset += count;
      grouped.push({
        hostId: spec.scope.hostId,
        chatIds: spec.scope.chatIds,
        dead: spec.dead,
        reachable: spec.reachable,
        data: result.data,
        hasAnswer: result.hasAnswer,
        isPending: result.isPending,
        error: result.error,
      });
    }
    return grouped;
  }, [results, specs]);
}
