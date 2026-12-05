import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { useIndicatorGeneration } from "@/hooks/notifications/use-indicator-generation";
import type { UseQueryResult } from "@tanstack/react-query";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useRetainedIndicatorResponses } from "@/hooks/notifications/use-retained-indicator-responses";
import { mergeIndicatorResponses } from "@/hooks/notifications/indicator-query-utils";
import {
  combineIndicatorResults,
  indicatorRequests,
  type CombinedIndicatorResults,
} from "@/hooks/notifications/indicator-query-utils";
export { indicatorRequests } from "@/hooks/notifications/indicator-query-utils";
import { useIndicatorsVisible } from "@/components/notifications/indicator-visibility-context";
import { useCallback, useMemo } from "react";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClientForHostIdWhen } from "@/hooks/host/use-host-client-for-host-id";
import { useNotificationResolveHostIdWhen } from "@/hooks/notifications/use-notification-host";
import { useHostQueriesWhen } from "@/hooks/host/use-host-queries";
import { NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR } from "@/lib/notifications/notification-feed-mode";
import { notificationsQueryKeys, queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export type IndicatorFreshnessMode = "base" | "activity";

export interface UseHostNotificationIndicatorsArgs {
  readonly freshnessMode: IndicatorFreshnessMode;
  /**
   * The host to ASK. Required, and required to be explicit: this RPC is
   * computed over ONE host's SQLite rows, so an answer is only about the
   * entities that host owns. A caller that reaches for the app-wide active
   * host because it is the easy one to get is exactly how a chat bound to
   * another host ends up asking a machine that has never heard of it - and how
   * a host-minted id that two hosts happen to share lights the wrong surface.
   *
   * `null` means the NOTIFICATION host - the machine whose feed the
   * notification centre renders - which is the right answer only for a caller
   * whose ids are EPIC ids: an Epic is a shared cloud entity rather than a
   * host-owned record, so the question is "what does the centre's machine
   * hold about it". Only when no local host exists does resolution fall back
   * to the app-wide active client.
   *
   * Resolution stays INSIDE this hook rather than being hoisted to the caller,
   * because this module is the seam every consuming surface's test already
   * replaces. A caller that resolved its own client would reach the host
   * runtime around that seam, and every suite rendering such a surface would
   * have to start providing one.
   */
  readonly hostId: string | null;
  readonly epicIds: ReadonlyArray<string>;
  readonly chatIds: ReadonlyArray<string>;
  /** Chat ids do not encode durable home; callers that select a home provide
   * their owning epic for exact partitioning. */
  readonly chatEpicIds?: Readonly<Record<string, string>>;
  readonly home?: "local";
  readonly enabled: boolean;
}

export interface HostNotificationIndicatorsQuery {
  readonly data: HostNotificationsIndicatorStateResponse;
  readonly displayData: HostNotificationsIndicatorStateResponse;
  /** Every requested chunk has returned an answer in the current query. */
  readonly hasAnswer: boolean;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly error: HostRpcError | null;
  readonly refetch: () => Promise<void>;
  /**
   * The host that ANSWERED, so consumers can file the rows under it without
   * repeating the lookup - and, more to the point, without a second lookup
   * that could name a different machine than the one this request went to.
   * `null` when there is no notification host to ask.
   */
  readonly hostId: string | null;
}

/**
 * One surface-level indicator observer. The visible ids are canonicalized and
 * split into cap-sized requests, so normal surfaces issue one RPC and very
 * large surfaces grow by bounded pages rather than one observer per row.
 * Epic chunks are crossed with chat chunks because every task aggregate must
 * receive the complete live-chat whitelist.
 */
export function useHostNotificationIndicators(
  args: UseHostNotificationIndicatorsArgs,
): HostNotificationIndicatorsQuery {
  // The caller-named owner when present; otherwise the NOTIFICATION host,
  // never the app-wide active one. A `null` caller is asking about the feed
  // the notification centre renders (`home: local` is a partition question
  // ABOUT that machine), and that centre is pinned to the local host - asked
  // of a different host it describes that host's local partition instead, so
  // indicators light for rows the feed does not hold and stay dark for rows
  // it does. The id-half hook keeps this null-safe in provider-less trees;
  // only when no local host exists does the resolver fall back to the
  // app-wide client, which is the pre-local-room behaviour.
  const visible = useIndicatorsVisible();
  const notificationHostId = useNotificationResolveHostIdWhen(visible);
  const resolvedHostId = args.hostId ?? notificationHostId;
  const client = useHostClientForHostIdWhen(resolvedHostId, visible);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const requests = useMemo(
    () =>
      indicatorRequests(
        args.epicIds,
        args.chatIds,
        args.chatEpicIds ?? {},
        args.home,
      ),
    [args.epicIds, args.chatIds, args.chatEpicIds, args.home],
  );
  const generation = useIndicatorGeneration();
  const combine = useCallback(
    (
      results: Array<
        UseQueryResult<HostNotificationsIndicatorStateResponse, HostRpcError>
      >,
    ) => {
      void generation;
      return combineIndicatorResults(results);
    },
    [generation],
  );
  const combined = useHostQueriesWhen<
    HostRpcRegistry,
    "host.notifications.indicatorState",
    CombinedIndicatorResults
  >({
    client,
    observe: visible && requests.length > 0,
    requests: (visible ? requests : []).map((params) => ({
      method: "host.notifications.indicatorState",
      params,
    })),
    cacheKeyIdentity:
      userId === null
        ? undefined
        : notificationsQueryKeys.indicatorIdentity(userId),
    // Third member of the same class as `clearAll` and `markAllRead`:
    // `indicatorState` has an EMPTY `downgradePathsFromLatest`, so a peer that
    // came back below `@1.1` STRIPS `home` and answers 200 with flags computed
    // over the whole origin - the indicator then claims unread and attention
    // state for rows the partitioned feed does not show, and the query caches
    // that as truth.
    //
    // The floor rides only a SELECTED request, so a whole-origin indicator
    // read pays nothing. Refusing costs the refresh, not the data: TanStack
    // keeps the last good response and retries, so the visible failure is a
    // stale dot rather than a confidently wrong one.
    requiredHostMethodVersion: () =>
      args.home === undefined
        ? null
        : {
            method: "host.notifications.indicatorState",
            version: {
              major: 1,
              minor: NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR,
            },
          },
    options: {
      notifyOnChangeProps: [
        "data",
        "error",
        "isFetching",
        "isPending",
        "isStale",
      ],
      enabled: args.enabled && userId !== null,
      ...(args.freshnessMode === "activity"
        ? { staleTime: Infinity, refetchOnMount: "always" as const }
        : {}),
    },
    combine,
  });
  const readinessHostId =
    visible && requests.length > 0 ? readHostReadiness(client).hostId : null;
  const keys = useMemo(
    () =>
      (visible ? requests : []).map((params) =>
        hashAppQueryKey([
          ...queryKeys.hostMethod<
            HostRpcRegistry,
            "host.notifications.indicatorState"
          >(readinessHostId, "host.notifications.indicatorState", params),
          ...(userId === null
            ? []
            : [notificationsQueryKeys.indicatorIdentity(userId)]),
        ]),
      ),
    [visible, requests, readinessHostId, userId],
  );
  const displayResponses = useRetainedIndicatorResponses({
    keys,
    responses: combined.responses,
    visible,
    authorized: userId !== null,
  });
  const displayData = useMemo(
    () => mergeIndicatorResponses(displayResponses),
    [displayResponses],
  );
  const { refetches } = combined;
  const refetch = useCallback(async (): Promise<void> => {
    await Promise.all(refetches.map((run) => run()));
  }, [refetches]);
  return useMemo(
    () => ({
      data: combined.data,
      displayData,
      hasAnswer: combined.hasAnswer,
      isPending: combined.isPending,
      isFetching: combined.isFetching,
      error: combined.error,
      refetch,
      hostId: resolvedHostId,
    }),
    [combined, displayData, refetch, resolvedHostId],
  );
}
