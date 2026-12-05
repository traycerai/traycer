import { replaceEqualDeep } from "@tanstack/react-query";
import { shallow } from "zustand/shallow";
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
  const scopes = useStableValue(props.scopes, sameHostScopes);
  const chatEpicIds = useStableValue(props.chatEpicIds, shallow);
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
  const folded = useMemo(() => {
    if (hosts.length === 0) {
      return {
        indicators: base,
        attested: attestedCloud,
        freshHosts: inheritedFresh,
      };
    }
    const displayed = new NotificationIndicatorAccumulator(base);
    const attested = new NotificationIndicatorAccumulator(attestedCloud);
    const freshHosts = { ...inheritedFresh };
    for (const host of hosts) {
      const hostFresh =
        !host.dead &&
        host.reachable &&
        !feedModeSettling &&
        host.hasAnswer &&
        !host.isPending &&
        host.error === null;
      const servesDelta = forkOnlyHostIds.has(host.hostId);
      const forkOnly =
        cloudFeedLiveElsewhere(cloudFresh, servingHostId, host.hostId) ||
        servesDelta;
      if (!isCloud) {
        displayed.merge(host.hostId, host.data);
      } else if (forkOnly) {
        displayed.mergePendingForks(host.hostId, host.data);
      } else {
        displayed.mergeLocalPartition(host.hostId, host.data, {
          epicIds: NO_EPIC_IDS,
          chatIds: host.chatIds,
        });
      }

      mergeHostAttestation(attested, {
        hostId: host.hostId,
        answer: host.data,
        fresh: hostFresh,
        forkOnly: isCloud && forkOnly,
        delta: servesDelta
          ? (deltaByOrigin[host.hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE)
          : undefined,
      });
      freshHosts[host.hostId] = hostFresh && (!isCloud || cloudFresh);
    }
    return {
      indicators: displayed.snapshot(),
      attested: attested.snapshot(),
      freshHosts,
    };
  }, [
    base,
    attestedCloud,
    inheritedFresh,
    hosts,
    feedModeSettling,
    forkOnlyHostIds,
    cloudFresh,
    servingHostId,
    isCloud,
    deltaByOrigin,
  ]);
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

function sameHostScopes(
  left: ReadonlyArray<ChatIndicatorHostScope>,
  right: ReadonlyArray<ChatIndicatorHostScope>,
): boolean {
  return (
    left.length === right.length &&
    left.every((scope, index) => {
      const other = right[index];
      return (
        scope.hostId === other.hostId && shallow(scope.chatIds, other.chatIds)
      );
    })
  );
}

function sameFolded<T>(left: T, right: T): boolean {
  return replaceEqualDeep(left, right) === left;
}
