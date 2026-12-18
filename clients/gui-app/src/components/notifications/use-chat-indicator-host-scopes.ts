import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useContext, useEffect, useMemo } from "react";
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
import { forgetNotificationIndicators } from "@/lib/notifications/notification-indicator-cache";
import {
  EMPTY_INDICATOR_STATE_RESPONSE,
  NotificationIndicatorAccumulator,
  mergeIndicatorStateResponses,
  selectCloudNotificationIndicatorProjection,
  type NotificationIndicatorRecords,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";

const NO_EPIC_IDS: ReadonlyArray<string> = [];
const NO_UNASKED_HOSTS: ReadonlySet<string> = new Set();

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

/**
 * One batch for the chats on screen. In cloud mode every computer's dots are
 * the cloud rows, and the serving host alone is asked, only while the cloud
 * feed is not live and it serves this client no copy delta. Local mode asks
 * each chat's own computer, because nothing else holds them.
 */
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
  const { rows: cloudRows, deltaRows, deltaHostIds } = useCloudIndicatorRows();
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
  // While the cloud feed is live the serving host's local partition is empty,
  // and under a copy delta the merged set already holds its rows: neither
  // answer would add a row, so neither is asked for.
  const unaskedHostIds = useMemo(() => {
    if (!isCloud) return NO_UNASKED_HOSTS;
    const unasked = new Set<string>();
    for (const scope of scopes) {
      if (
        cloudFresh ||
        scope.hostId !== servingHostId ||
        deltaHostIds.has(scope.hostId)
      ) {
        unasked.add(scope.hostId);
      }
    }
    return unasked;
  }, [isCloud, scopes, servingHostId, cloudFresh, deltaHostIds]);
  const queryClient = useQueryClient();
  useEffect(() => {
    for (const hostId of unaskedHostIds) {
      forgetNotificationIndicators(queryClient, hostId);
    }
  }, [queryClient, unaskedHostIds]);
  const hosts = useFleetNotificationIndicators({
    scopes,
    unaskedHostIds,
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
      asked: host.asked,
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
          a.asked === b.asked
        );
      }),
  );
  const indicators = useMemo(() => {
    if (displayedHosts.length === 0) return base;
    const displayed = new NotificationIndicatorAccumulator(base);
    for (const host of displayedHosts) {
      // An unasked computer has no answer. Its dots are the cloud rows
      // already in `base`; folding an empty answer would replace them.
      if (!host.asked) continue;
      if (!isCloud) displayed.merge(host.hostId, host.data);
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
      const fresh = hostAnswerFresh(host, feedModeSettling);
      return {
        hostId: host.hostId,
        answer: displayedHosts[index].data,
        fresh,
        asked: host.asked,
        delta: deltaHostIds.has(host.hostId)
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
          a.asked === b.asked &&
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
      next[host.hostId] =
        hostAnswerFresh(host, feedModeSettling) && (!isCloud || cloudFresh);
    }
    return next;
  }, [inheritedFresh, hosts, feedModeSettling, cloudFresh, isCloud]);
  const attestation = { attested, freshHosts };
  const folded = { indicators, ...attestation };
  return useStableValue(folded, sameFolded);
}

/**
 * Whether a host's part of the surface is current. A host that is not asked
 * has no answer to wait for: its part is the cloud rows.
 */
function hostAnswerFresh(
  host: {
    readonly dead: boolean;
    readonly reachable: boolean;
    readonly asked: boolean;
    readonly hasAnswer: boolean;
    readonly isPending: boolean;
    readonly error: unknown;
  },
  feedModeSettling: boolean,
): boolean {
  if (feedModeSettling) return false;
  // Nothing was asked of this computer, so nothing of it is outstanding.
  // Whether it is reachable does not gate the cloud rows that stand for it.
  if (!host.asked) return true;
  if (host.dead || !host.reachable) return false;
  return host.hasAnswer && !host.isPending && host.error === null;
}

function mergeHostAttestation(
  accumulator: NotificationIndicatorAccumulator,
  input: {
    readonly hostId: string;
    readonly answer: NotificationIndicatorRecords;
    readonly fresh: boolean;
    readonly asked: boolean;
    readonly delta: NotificationIndicatorRecords | undefined;
  },
): void {
  if (input.delta !== undefined) {
    accumulator.merge(input.hostId, input.delta);
  }
  // A copy delta attests on its own. An unasked computer has no indicator
  // answer to fold beside it.
  if (!input.asked || !input.fresh) return;
  accumulator.merge(input.hostId, input.answer);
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
