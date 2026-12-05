import { replaceEqualDeep } from "@tanstack/react-query";
import { shallow } from "zustand/shallow";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useStore } from "zustand";
import {
  useIndicatorsVisible,
  useVisibleIndicatorStore,
} from "@/components/notifications/indicator-visibility-context";
import { useContext, useMemo, useState } from "react";
import { ChatIndicatorFreshHostsContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { useFleetNotificationIndicators } from "@/hooks/notifications/use-fleet-notification-indicators";
import { useNotificationsServingHostIdWhen } from "@/hooks/host/use-notifications-serving-host-entry";
import { type HostNotificationIndicatorsQuery } from "@/hooks/notifications/use-host-notification-indicators-query";
import {
  useNotificationFeedMode,
  useNotificationFeedModeSettling,
} from "@/lib/notifications/notification-feed-mode";
import { useNotificationIndicatorsSnapshot } from "@/components/notifications/notification-indicator-context";
import type { ChatIndicatorHostScope } from "@/lib/notifications/chat-indicator-scopes";
import { cloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useCloudIndicatorRowsWhenVisible } from "@/stores/notifications/host-copy-delta";
import {
  cloudFeedLiveElsewhere,
  EMPTY_INDICATOR_STATE_RESPONSE,
  mergeHostPendingForkIntoCloudIndicators,
  mergeLocalPartitionIntoCloudIndicators,
  mergeIndicatorStateResponses,
  selectCloudNotificationIndicatorProjection,
  type NotificationIndicatorRecords,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";

/**
 * Notification indicators for chat ids that do NOT all belong to one host.
 *
 * `useNotificationIndicators` is one hook call and therefore one host, which is
 * correct for a surface whose ids are all owned by the same machine. A canvas
 * tab strip is not that surface: tabs bind a `hostId` for life, a strip can hold
 * a retained tab from host B beside a live one on host A, and
 * `host.notifications.indicatorState` is computed over ONE host's SQLite rows.
 * Asking the connected host about every tab's chat id gets both errors at once -
 * host B's `pendingFork` never lights, and a host-minted id that A happens to
 * share lights the wrong tab from an unrelated chat.
 *
 * A single batch asks each owner and folds its answer into one surface.
 *
 * The residual, stated rather than hidden: the merged map is keyed by `chatId`
 * alone, so two DIFFERENT chats on two hosts that share an id still collapse
 * into one entry (their flags OR together). Fixing that means keying the context
 * and every consumer on `(hostId, chatId)`. What this does fix is the far more
 * common pair - the cross-host tab that could never light, and the connected
 * host answering about a chat it has never owned.
 */

const NO_EPIC_IDS: ReadonlyArray<string> = [];
const NO_SURFACE_INDICATORS: SurfaceNotificationIndicators = {
  ...EMPTY_INDICATOR_STATE_RESPONSE,
  byOriginHostId: {},
};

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

export function useChatIndicatorHostScopes(
  props: ChatIndicatorHostScopesProps,
) {
  const visible = useIndicatorsVisible();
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
  } = useCloudIndicatorRowsWhenVisible(visible);
  const cloudStore = useVisibleIndicatorStore(cloudNotificationsStore, visible);
  const cloudFresh = useStore(
    cloudStore,
    (state) => state.hasSnapshot && state.connectionState === "connected",
  );
  // The cloud snapshot is the base every host answer folds into, and it is
  // host-INDEPENDENT: a cloud row produced on any machine is already in this
  // client's snapshot, which is the whole reason cloud mode exists. Only the
  // host-local bits below have to be asked for per host.
  const base = useMemo<SurfaceNotificationIndicators>(() => {
    if (!isCloud) return inherited;
    // This scope often sits beneath an Epic-indicator provider. Keep that
    // outer answer, then add only the cloud chat rows this fan-out owns;
    // replacing the base would erase every header Epic light as soon as a
    // chat-host scope mounted.
    //
    // The per-origin buckets have to come along with the aggregate. A
    // host-bound consumer (`useSurfaceNotificationIndicatorState` with the
    // tab's `originHostId`) reads its host's BUCKET, never the aggregate, so a
    // cloud row that only reached the aggregate lit nothing for the tab it
    // was about - and the host answers below fold only the `home: local`
    // partition into those buckets, which by construction excludes it.
    const cloud = selectCloudNotificationIndicatorProjection(
      cloudRows,
      NO_EPIC_IDS,
      allChatIds,
    );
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
  }, [isCloud, inherited, cloudRows, allChatIds]);
  // Every accepted delta's rows alone, by origin: each host answer attests
  // its own with its fresh answer, while the stale copy stays unattested.
  const deltaIndicators = useMemo<SurfaceNotificationIndicators>(() => {
    if (!isCloud) return NO_SURFACE_INDICATORS;
    const projection = selectCloudNotificationIndicatorProjection(
      deltaRows,
      NO_EPIC_IDS,
      allChatIds,
    );
    return {
      ...projection.aggregate,
      byOriginHostId: projection.byOriginHostId,
    };
  }, [isCloud, deltaRows, allChatIds]);
  const attestedCloud = useMemo(() => {
    if (!isCloud || !cloudFresh) return EMPTY_INDICATOR_STATE_RESPONSE;
    const projection = selectCloudNotificationIndicatorProjection(
      cloudRows,
      NO_EPIC_IDS,
      allChatIds,
    );
    return {
      ...projection.aggregate,
      byOriginHostId: projection.byOriginHostId,
    };
  }, [isCloud, cloudFresh, cloudRows, allChatIds]);
  const inheritedFresh = useContext(ChatIndicatorFreshHostsContext);
  const feedModeSettling = useNotificationFeedModeSettling();
  const servingHostId = useNotificationsServingHostIdWhen(visible);
  const hosts = useFleetNotificationIndicators({
    scopes,
    visible,
    chatEpicIds,
    freshnessMode: props.freshnessMode,
    isCloud,
    enabled: visible && !(isCloud && feedModeSettling),
  });
  const folded = useMemo(() => {
    let indicators = base;
    let attested = attestedCloud;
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
      indicators = foldHostIndicators({
        isCloud,
        inherited: indicators,
        hostAnswer: host.displayData,
        hostId: host.hostId,
        chatIds: host.chatIds,
        forkOnly,
      });
      attested = foldHostAttested({
        hostFresh,
        inherited: attested,
        delta: servesDelta
          ? originIndicators(deltaIndicators, host.hostId)
          : null,
        hostAnswer: host.data,
        hostId: host.hostId,
        forkOnly: isCloud && forkOnly,
      });
      freshHosts[host.hostId] = hostFresh && (!isCloud || cloudFresh);
    }
    return { indicators, attested, freshHosts };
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
    deltaIndicators,
  ]);
  const stableFolded = useStableValue(folded, sameFolded);
  const [lastVisible, setLastVisible] = useState(stableFolded);
  if (visible && lastVisible !== stableFolded) setLastVisible(stableFolded);
  return visible ? stableFolded : lastVisible;
}

/** Fold one host answer into the surface indicators. */
function foldHostIndicators(input: {
  readonly isCloud: boolean;
  readonly inherited: SurfaceNotificationIndicators;
  readonly hostAnswer: HostNotificationIndicatorsQuery["data"];
  readonly hostId: string;
  readonly chatIds: ReadonlyArray<string>;
  readonly forkOnly: boolean;
}): SurfaceNotificationIndicators {
  const { inherited, hostAnswer, hostId } = input;
  if (!input.isCloud) {
    return {
      ...mergeIndicatorStateResponses(inherited, hostAnswer),
      // This answer came from exactly one host, so its rows file under that
      // host's origin - same rule the single-host hook applies.
      byOriginHostId: {
        ...inherited.byOriginHostId,
        [hostId]: mergeIndicatorStateResponses(
          inherited.byOriginHostId?.[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
          hostAnswer,
        ),
      },
    };
  }
  const requested = { epicIds: NO_EPIC_IDS, chatIds: input.chatIds };
  return input.forkOnly
    ? mergeHostPendingForkIntoCloudIndicators(inherited, hostAnswer, hostId)
    : mergeLocalPartitionIntoCloudIndicators(
        inherited,
        hostAnswer,
        hostId,
        requested,
      );
}

/** One origin's bucket of `indicators`, as a surface of its own. */
function originIndicators(
  indicators: SurfaceNotificationIndicators,
  hostId: string,
): SurfaceNotificationIndicators {
  const bucket =
    indicators.byOriginHostId?.[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE;
  return { ...bucket, byOriginHostId: { [hostId]: bucket } };
}

/** The attested positives with this host's delta rows added, which its
 * stream attests on its own, and the host's answer too while it is fresh
 * (`pendingFork` alone while the delta stands in for the origin). */
function foldHostAttested(input: {
  readonly hostFresh: boolean;
  readonly inherited: SurfaceNotificationIndicators;
  readonly delta: SurfaceNotificationIndicators | null;
  readonly hostAnswer: NotificationIndicatorRecords;
  readonly hostId: string;
  readonly forkOnly: boolean;
}): SurfaceNotificationIndicators {
  const withDelta =
    input.delta === null
      ? input.inherited
      : withIndicators(input.inherited, input.delta);
  if (!input.hostFresh) return withDelta;
  return attestedWithHostAnswer(
    withDelta,
    input.hostAnswer,
    input.hostId,
    input.forkOnly,
  );
}

/** `extra` folded into `base`, aggregate and per-origin buckets alike. */
function withIndicators(
  base: SurfaceNotificationIndicators,
  extra: SurfaceNotificationIndicators,
): SurfaceNotificationIndicators {
  const byOriginHostId: Record<string, NotificationIndicatorRecords> = {
    ...base.byOriginHostId,
  };
  for (const [originHostId, bucket] of Object.entries(
    extra.byOriginHostId ?? {},
  )) {
    byOriginHostId[originHostId] = mergeIndicatorStateResponses(
      byOriginHostId[originHostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
      bucket,
    );
  }
  return { ...mergeIndicatorStateResponses(base, extra), byOriginHostId };
}

/**
 * The attested positives with one fresh host answer added. The same authority
 * as the displayed fold: an answer taken while the cloud feed is live through
 * another host attests `pendingFork` alone.
 */
function attestedWithHostAnswer(
  inherited: SurfaceNotificationIndicators,
  hostAnswer: NotificationIndicatorRecords,
  hostId: string,
  forkOnly: boolean,
): SurfaceNotificationIndicators {
  if (forkOnly) {
    return mergeHostPendingForkIntoCloudIndicators(
      inherited,
      hostAnswer,
      hostId,
    );
  }
  return {
    ...mergeIndicatorStateResponses(inherited, hostAnswer),
    byOriginHostId: {
      ...inherited.byOriginHostId,
      [hostId]: mergeIndicatorStateResponses(
        inherited.byOriginHostId?.[hostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
        hostAnswer,
      ),
    },
  };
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
