import { replaceEqualDeep } from "@tanstack/react-query";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useContext, useMemo } from "react";
import { ChatIndicatorFreshHostsContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { useFleetNotificationIndicators } from "@/hooks/notifications/use-fleet-notification-indicators";
import { useNotificationsServingHostId } from "@/hooks/host/use-notifications-serving-host-entry";
import {
  useNotificationFeedMode,
  useNotificationFeedModeSettling,
} from "@/lib/notifications/notification-feed-mode";
import { useNotificationIndicatorsSnapshot } from "@/components/notifications/notification-indicator-context";
import type { ChatIndicatorHostScope } from "@/lib/notifications/chat-indicator-scopes";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useCloudIndicatorRows } from "@/stores/notifications/host-copy-delta";
import {
  cloudFeedLiveElsewhere,
  EMPTY_INDICATOR_STATE_RESPONSE,
  NotificationIndicatorAccumulator,
  mergeIndicatorStateResponses,
  selectCloudNotificationIndicatorProjection,
  type NotificationIndicatorRecords,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";

const NO_EPIC_IDS: ReadonlyArray<string> = [];

export interface ChatIndicatorHostScopesProps {
  readonly freshnessMode: "base" | "activity";
  readonly scopes: ReadonlyArray<ChatIndicatorHostScope>;
  /**
   * Owning epic per chat id, when the surface knows it. Chat ids do not
   * encode durable home, so this is what lets each host request ask for its
   * exact `home: local` partition in mixed mode - the same exactness the
   * single-host `useNotificationIndicators` path gets from its callers -
   * instead of a whole-origin answer.
   */
  readonly chatEpicIds?: Readonly<Record<string, string>>;
}

/** A single batch asks each chat's owner and folds its answer into the surface. */
export function useChatIndicatorHostScopes(
  props: ChatIndicatorHostScopesProps,
) {
  const scopes = props.scopes;
  const chatEpicIds = props.chatEpicIds;
  const isCloud = useNotificationFeedMode() === "cloud";
  const inherited = useNotificationIndicatorsSnapshot();
  const allChatIds = useMemo(
    () => scopes.flatMap((scope) => [...scope.chatIds]),
    [scopes],
  );
  // The merged set, as the list shows it: the copy under every accepted
  // copy delta, with those deltas' rows, each under its own host
  // (`host-copy-delta.ts`).
  const {
    rows: cloudRows,
    deltaRows,
    forkOnlyHostIds,
  } = useCloudIndicatorRows();
  const cloudFresh = useCloudNotificationsStore(
    (state) => state.hasSnapshot && state.connectionState === "connected",
  );
  const cloud = useMemo(
    () =>
      isCloud
        ? selectCloudNotificationIndicatorProjection(
            cloudRows,
            NO_EPIC_IDS,
            allChatIds,
          )
        : null,
    [isCloud, cloudRows, allChatIds],
  );
  const base = useMemo<SurfaceNotificationIndicators>(() => {
    if (cloud === null) return inherited;
    // A header's inherited Epic indicators and the projected cloud chats both
    // contribute, including their origin buckets for host-bound readers.
    const byOriginHostId: Record<string, NotificationIndicatorRecords> = {
      ...inherited.byOriginHostId,
    };
    for (const [originHostId, bucket] of Object.entries(cloud.byOriginHostId)) {
      byOriginHostId[originHostId] = mergeIndicatorStateResponses(
        byOriginHostId[originHostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
        bucket,
      );
    }
    return {
      ...mergeIndicatorStateResponses(inherited, cloud.aggregate),
      byOriginHostId,
    };
  }, [cloud, inherited]);
  const deltaByOrigin = useMemo(
    () =>
      isCloud
        ? selectCloudNotificationIndicatorProjection(
            deltaRows,
            NO_EPIC_IDS,
            allChatIds,
          ).byOriginHostId
        : {},
    [isCloud, deltaRows, allChatIds],
  );
  const attestedCloud = useMemo<SurfaceNotificationIndicators>(
    () =>
      cloud === null || !cloudFresh
        ? EMPTY_INDICATOR_STATE_RESPONSE
        : { ...cloud.aggregate, byOriginHostId: cloud.byOriginHostId },
    [cloud, cloudFresh],
  );
  const inheritedFresh = useContext(ChatIndicatorFreshHostsContext);
  const feedModeSettling = useNotificationFeedModeSettling();
  const servingHostId = useNotificationsServingHostId();
  const hosts = useFleetNotificationIndicators({
    scopes,
    chatEpicIds,
    freshnessMode: props.freshnessMode,
    isCloud,
    enabled: !(isCloud && feedModeSettling),
  });
  const displayedHosts = useStableValue(
    hosts.map((host) => ({
      hostId: host.hostId,
      chatIds: host.chatIds,
      data: host.data,
      forkOnly:
        isCloud &&
        (cloudFeedLiveElsewhere(cloudFresh, servingHostId, host.hostId) ||
          forkOnlyHostIds.has(host.hostId)),
    })),
    (left, right) =>
      left.length === right.length &&
      left.every((a, index) => {
        const b = right[index];
        return (
          a.hostId === b.hostId &&
          (a.chatIds === b.chatIds ||
            (a.chatIds.length === b.chatIds.length &&
              a.chatIds.every((id, i) => id === b.chatIds[i]))) &&
          sameIndicatorAnswer(a.data, b.data) &&
          a.forkOnly === b.forkOnly
        );
      }),
  );
  const indicators = useMemo(() => {
    if (displayedHosts.length === 0) return base;
    const displayed = new NotificationIndicatorAccumulator(base);
    for (const host of displayedHosts) {
      if (!isCloud) displayed.merge(host.hostId, host.data);
      else if (host.forkOnly)
        displayed.mergePendingForks(host.hostId, host.data);
      else
        displayed.mergeLocalPartition(host.hostId, host.data, {
          epicIds: NO_EPIC_IDS,
          chatIds: host.chatIds,
        });
    }
    return displayed.snapshot();
  }, [base, displayedHosts, isCloud]);
  const attestedInputs = useStableValue(
    hosts.map((host, index) => {
      const fresh =
        !host.dead &&
        host.reachable &&
        !feedModeSettling &&
        host.hasAnswer &&
        !host.isPending &&
        host.error === null;
      return {
        hostId: host.hostId,
        answer: displayedHosts[index].data,
        fresh,
        forkOnly: displayedHosts[index].forkOnly,
        delta: forkOnlyHostIds.has(host.hostId)
          ? (deltaByOrigin[host.hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE)
          : undefined,
      };
    }),
    (left, right) =>
      left.length === right.length &&
      left.every((a, index) => {
        const b = right[index];
        return (
          a.hostId === b.hostId &&
          a.answer === b.answer &&
          a.fresh === b.fresh &&
          a.forkOnly === b.forkOnly &&
          a.delta === b.delta
        );
      }),
  );
  const attested = useMemo(() => {
    if (attestedInputs.length === 0) return attestedCloud;
    const accumulator = new NotificationIndicatorAccumulator(attestedCloud);
    for (const input of attestedInputs)
      mergeHostAttestation(accumulator, input);
    return accumulator.snapshot();
  }, [attestedCloud, attestedInputs]);
  const freshHosts = useMemo(() => {
    if (hosts.length === 0) return inheritedFresh;
    const next = { ...inheritedFresh };
    for (const host of hosts) {
      const fresh =
        !host.dead &&
        host.reachable &&
        !feedModeSettling &&
        host.hasAnswer &&
        !host.isPending &&
        host.error === null;
      next[host.hostId] = fresh && (!isCloud || cloudFresh);
    }
    return next;
  }, [inheritedFresh, hosts, feedModeSettling, cloudFresh, isCloud]);
  const attestation = { attested, freshHosts };
  const folded = { indicators, ...attestation };
  return useStableValue(folded, sameFolded);
}

function mergeHostAttestation(
  accumulator: NotificationIndicatorAccumulator,
  input: {
    readonly hostId: string;
    readonly answer: NotificationIndicatorRecords;
    readonly fresh: boolean;
    readonly forkOnly: boolean;
    readonly delta: NotificationIndicatorRecords | undefined;
  },
): void {
  if (input.delta !== undefined) {
    accumulator.merge(input.hostId, input.delta);
  }
  if (!input.fresh) return;
  if (input.forkOnly) {
    accumulator.mergePendingForks(input.hostId, input.answer);
  } else {
    accumulator.merge(input.hostId, input.answer);
  }
}

function sameIndicatorAnswer(
  left: NotificationIndicatorRecords,
  right: NotificationIndicatorRecords,
): boolean {
  if (left === right) return true;
  if (Object.keys(left.chats).length !== Object.keys(right.chats).length)
    return false;
  return replaceEqualDeep(left, right) === left;
}

function sameFolded<T extends { indicators: SurfaceNotificationIndicators }>(
  left: T,
  right: T,
): boolean {
  // A newly arrived chunk can change the number of rows. In that case
  // no structural comparison of the old and new surfaces can succeed.
  if (
    left.indicators.chats !== right.indicators.chats &&
    Object.keys(left.indicators.chats).length !==
      Object.keys(right.indicators.chats).length
  )
    return false;
  return replaceEqualDeep(left, right) === left;
}
