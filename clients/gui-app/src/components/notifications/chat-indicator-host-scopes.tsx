import { useContext, useMemo, type ReactNode } from "react";
import {
  ChatIndicatorAttestedContext,
  ChatIndicatorFreshHostsContext,
} from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useNotificationsServingHostId } from "@/hooks/host/use-notifications-serving-host-entry";
import {
  useHostNotificationIndicators,
  type HostNotificationIndicatorsQuery,
} from "@/hooks/notifications/use-host-notification-indicators-query";
import {
  useNotificationFeedMode,
  useNotificationFeedModeSettling,
} from "@/lib/notifications/notification-feed-mode";
import { useNotificationIndicatorsSnapshot } from "@/components/notifications/notification-indicator-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import type { ChatIndicatorHostScope } from "@/lib/notifications/chat-indicator-scopes";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useCloudIndicatorRows } from "@/stores/notifications/host-copy-delta";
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
 * The fan-out is a nest of providers rather than a loop, because one host is one
 * hook call and the number of hosts is data. Each layer asks its own host about
 * its own ids and folds the answer into what it inherited, so a consumer below
 * still reads one merged, chatId-keyed map through the context it already used.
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

export function ChatIndicatorHostScopes(props: {
  readonly freshnessMode: "base" | "activity";
  readonly scopes: ReadonlyArray<ChatIndicatorHostScope>;
  /**
   * Owning epic per chat id, when the surface knows it. Chat ids do not
   * encode durable home, so this is what lets each host layer ask for its
   * exact `home: local` partition in mixed mode - the same exactness the
   * single-host `useNotificationIndicators` path gets from its callers -
   * instead of a whole-origin answer.
   */
  readonly chatEpicIds?: Readonly<Record<string, string>>;
  readonly children: ReactNode;
}): ReactNode {
  const isCloud = useNotificationFeedMode() === "cloud";
  const inherited = useNotificationIndicatorsSnapshot();
  const allChatIds = useMemo(
    () => props.scopes.flatMap((scope) => [...scope.chatIds]),
    [props.scopes],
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
  // The cloud snapshot is the base every host layer folds into, and it is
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
    // was about - and the host layers below fold only the `home: local`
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
  // Every accepted delta's rows alone, by origin: each host's layer attests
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
  return (
    <ChatIndicatorAttestedContext.Provider value={attestedCloud}>
      <NotificationIndicatorsProvider indicators={base}>
        <ChatIndicatorHostLayers
          scopes={props.scopes}
          freshnessMode={props.freshnessMode}
          chatEpicIds={props.chatEpicIds}
          isCloud={isCloud}
          forkOnlyHostIds={forkOnlyHostIds}
          deltaIndicators={deltaIndicators}
        >
          {props.children}
        </ChatIndicatorHostLayers>
      </NotificationIndicatorsProvider>
    </ChatIndicatorAttestedContext.Provider>
  );
}

function ChatIndicatorHostLayers(props: {
  readonly freshnessMode: "base" | "activity";
  readonly scopes: ReadonlyArray<ChatIndicatorHostScope>;
  readonly chatEpicIds: Readonly<Record<string, string>> | undefined;
  readonly isCloud: boolean;
  /** Hosts whose plane is not released (`useCloudIndicatorRows`). */
  readonly forkOnlyHostIds: ReadonlySet<string>;
  /** Every accepted delta's rows, as indicators by origin. */
  readonly deltaIndicators: SurfaceNotificationIndicators;
  readonly children: ReactNode;
}): ReactNode {
  if (props.scopes.length === 0) return props.children;
  const [head, ...rest] = props.scopes;
  return (
    <ChatIndicatorHostLayer
      freshnessMode={props.freshnessMode}
      hostId={head.hostId}
      chatIds={head.chatIds}
      chatEpicIds={props.chatEpicIds}
      isCloud={props.isCloud}
      forkOnlyHostIds={props.forkOnlyHostIds}
      deltaIndicators={props.deltaIndicators}
    >
      <ChatIndicatorHostLayers
        scopes={rest}
        freshnessMode={props.freshnessMode}
        chatEpicIds={props.chatEpicIds}
        isCloud={props.isCloud}
        forkOnlyHostIds={props.forkOnlyHostIds}
        deltaIndicators={props.deltaIndicators}
      >
        {props.children}
      </ChatIndicatorHostLayers>
    </ChatIndicatorHostLayer>
  );
}

/**
 * One host's answer, folded into whatever the layers above already established.
 *
 * The two feed modes fold differently, and cloud mode's fold follows what was
 * ASKED: the layer requests the host's `home: local` partition, whose flags OR
 * into the cloud snapshot the base holds and whose counts stand for this
 * host's chats only when it answers its whole origin - the reasoning
 * `mergeLocalPartitionIntoCloudIndicators` documents. A host other than the one
 * serving this client's live cloud feed gives only `pendingFork`: its read
 * state is a cached answer the feed's own rows are newer than. Nor does any
 * host whose plane is not released - the notification host while it serves a
 * copy delta, and every other host this client opened a copy-delta stream to
 * while its cloud lane does not serve: the base already holds that host's
 * rows, merged with the copy, and its stream re-sends them on every change,
 * so no answer of this query is needed for them to move. Until its delta
 * arrives, its origin keeps the copy's rows. In local mode the host response
 * IS the answer, so it merges whole.
 */
function ChatIndicatorHostLayer(props: {
  readonly freshnessMode: "base" | "activity";
  readonly hostId: string;
  readonly chatIds: ReadonlyArray<string>;
  readonly chatEpicIds: Readonly<Record<string, string>> | undefined;
  readonly isCloud: boolean;
  readonly forkOnlyHostIds: ReadonlySet<string>;
  readonly deltaIndicators: SurfaceNotificationIndicators;
  readonly children: ReactNode;
}): ReactNode {
  // Same wait as `useNotificationIndicators`: a held `cloud` mode whose host
  // is re-negotiating must not ask for the `home: local` partition.
  const feedModeSettling = useNotificationFeedModeSettling();
  // A host the selection authority has confirmed DEAD is not asked. Its remote
  // session is parked at the relay with no host leg, so every read is refused
  // pre-send and the method's fixed 30s error lane re-asks forever - one
  // warning per attempt, for as long as a chat bound to that host is on
  // screen. The verdict is `dead` ONLY, the same rule `isSurfacePinDeposed`
  // states: `restarting-expected` is a hold the authority keeps its effective
  // host through, and a `null` lease is "nobody has spoken yet", not death.
  // The query keeps its last answer while disabled and refetches the moment
  // the lease recovers, so the dot goes stale rather than dark.
  const hostDead = useHostLease(props.hostId)?.status === "dead";
  const reachable = useHostReachability(props.hostId).status === "reachable";
  const cloudFresh = useCloudNotificationsStore(
    (state) => state.hasSnapshot && state.connectionState === "connected",
  );
  const host = useHostNotificationIndicators({
    freshnessMode: props.freshnessMode,
    hostId: props.hostId,
    epicIds: NO_EPIC_IDS,
    chatIds: props.chatIds,
    chatEpicIds: props.chatEpicIds,
    home: props.isCloud ? "local" : undefined,
    enabled:
      props.chatIds.length > 0 &&
      !hostDead &&
      !(props.isCloud && feedModeSettling),
  });
  const servingHostId = useNotificationsServingHostId();
  const inherited = useNotificationIndicatorsSnapshot();
  const inheritedFresh = useContext(ChatIndicatorFreshHostsContext);
  const inheritedAttested = useContext(ChatIndicatorAttestedContext);
  const hostFresh =
    !hostDead &&
    reachable &&
    !feedModeSettling &&
    host.hasAnswer &&
    !host.isPending &&
    host.error === null;
  const fresh = hostFresh && (!props.isCloud || cloudFresh);
  const servesDelta = props.forkOnlyHostIds.has(props.hostId);
  const forkOnly =
    cloudFeedLiveElsewhere(cloudFresh, servingHostId, props.hostId) ||
    servesDelta;
  const merged: SurfaceNotificationIndicators = useMemo(
    () =>
      layerIndicators({
        isCloud: props.isCloud,
        inherited,
        hostAnswer: host.data,
        hostId: props.hostId,
        chatIds: props.chatIds,
        forkOnly,
      }),
    [
      props.isCloud,
      inherited,
      host.data,
      props.hostId,
      props.chatIds,
      forkOnly,
    ],
  );
  // This host's own delta rows: facts its stream attests now, whatever this
  // layer's `indicatorState` answer is doing, while its delta stands in for
  // its whole origin.
  const ownDelta = useMemo(
    () =>
      servesDelta
        ? originIndicators(props.deltaIndicators, props.hostId)
        : null,
    [servesDelta, props.deltaIndicators, props.hostId],
  );
  // Keep the context values stable when their inputs are unchanged.
  const attested = useMemo(
    () =>
      layerAttested({
        hostFresh,
        inherited: inheritedAttested,
        delta: ownDelta,
        hostAnswer: host.data,
        hostId: props.hostId,
        forkOnly: props.isCloud && forkOnly,
      }),
    [
      hostFresh,
      ownDelta,
      inheritedAttested,
      host.data,
      props.hostId,
      props.isCloud,
      forkOnly,
    ],
  );
  const freshHosts = useMemo(
    () => ({ ...inheritedFresh, [props.hostId]: fresh }),
    [inheritedFresh, props.hostId, fresh],
  );
  return (
    <ChatIndicatorFreshHostsContext.Provider value={freshHosts}>
      <ChatIndicatorAttestedContext.Provider value={attested}>
        <NotificationIndicatorsProvider indicators={merged}>
          {props.children}
        </NotificationIndicatorsProvider>
      </ChatIndicatorAttestedContext.Provider>
    </ChatIndicatorFreshHostsContext.Provider>
  );
}

/** One host layer's answer folded into the indicators it inherited. */
function layerIndicators(input: {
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
      // This layer read exactly one host, so its rows file under that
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
 * stream attests on its own, and this layer's answer too while it is fresh
 * (`pendingFork` alone while the delta stands in for the origin). */
function layerAttested(input: {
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
