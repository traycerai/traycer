import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  NotificationsStreamClient,
  type NotificationsStreamCallbacks,
} from "@traycer-clients/shared/host-transport/notifications-stream-client";
import {
  acquireHostConnection,
  type HostConnectionLease,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { useHostClientFor } from "@/hooks/host/use-host-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { signInRecoveryForStream } from "@/lib/host/stream-presents-sign-in";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import {
  openNotificationsStream,
  useNotificationsStore,
  type NotificationsStreamClientFactory,
} from "@/stores/notifications/notifications-store";
import {
  markAgentActivityReconnecting,
  openAgentActivityStream,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import {
  openHostNotificationsStream,
  type HostNotificationsCloudLane,
  type HostNotificationsFeedFrame,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  cloudNotificationFeedId,
  openCloudNotificationsStream,
  selectCloudLaneServing,
  type CloudNotificationsState,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  getNotificationHostPlane,
  type NotificationHostPlane,
} from "@/stores/notifications/host-copy-delta";
import {
  servesCloudNotificationPartition,
  useHeldNotificationFeedMode,
  useNotificationFeedModeFor,
  type NotificationFeedMode,
} from "@/lib/notifications/notification-feed-mode";
import {
  useStreamMethodSchemaVersionFor,
  useStreamMethodSupportFor,
} from "@/lib/host/stream-runtime-context";
import { negotiatedActivityServesLocalOnly } from "@/lib/agent-activity-plane-admission";
import {
  NotificationCloudFeedPeerContext,
  NotificationFeedModeContext,
  NotificationFeedModeSettlingContext,
} from "@/lib/notifications/notification-feed-mode-context";
import { resetCloudEntityReadDriver } from "@/lib/notifications/cloud-entity-read-driver";
import {
  readFocusedHostNotificationPresence,
  setAppSuspended,
  subscribeHostNotificationPresence,
  type FocusedHostNotificationPresence,
  type HostNotificationPresenceFrame,
} from "@/lib/notifications/notification-presence";
import { getNotificationsStreamFactoryOverride } from "@/providers/notifications-stream-factory-override";
import {
  admitsLocalPlane,
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useAuthService, useHostClient } from "@/lib/host";
import { useNotificationsServingHostEntry } from "@/hooks/host/use-notifications-serving-host-entry";
import { useReactiveLocalHostEntry } from "@/hooks/host/use-reactive-local-host-entry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useNotificationShow } from "@/hooks/notifications/use-notifications";
import { useNotificationNotifies } from "@/hooks/notifications/use-notification-notifies";
import { useNotificationActivationWithNavigate } from "@/hooks/notifications/use-notification-activation";
import { useNotificationMarkEntityRead } from "@/hooks/notifications/use-notification-mark-entity-read-mutation";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  dismissResolvedRequestNotificationToasts,
  displayCloudSnapshotArrivals,
  displayHostChannelEmission,
  isResolvedRequestOpenedEntry,
  playNotificationChime,
  requestOpenedIdOfEntry,
  resetNotificationRequestToastTracking,
  type ResolvedRequestToastTarget,
  type ScopedHostNotificationId,
} from "@/lib/notifications/notification-display";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import {
  clearNotificationIndicatorCaches,
  COMPLETE_NOTIFICATION_INDICATORS_REASK_QUIET_MS,
  createCompleteNotificationIndicatorsReask,
  invalidateNotificationIndicators,
  invalidateNotificationIndicatorsForEntities,
} from "@/lib/notifications/notification-indicator-cache";
import {
  notificationEntitiesMatch,
  notificationEntityFromHostEntry,
  notificationEntityFromPayload,
  notificationEntityMatchesPresence,
  type NotificationNavigate,
} from "@/lib/notifications";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type {
  HostNotificationCloudEntryV213,
  HostNotificationsCloudFeedRowV113,
  HostNotificationsEntityRef,
} from "@traycer/protocol/host/notifications/contracts";
import {
  useNotificationReadActions,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { activationResultHandler } from "@/lib/notifications/notification-activation-result";
import { occurrenceKeyForNotification } from "@/lib/notifications/notification-occurrence";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import { installNotificationChimeAudioWarmup } from "@/lib/notifications/notification-chime";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  useRoutedStreamClient,
  type RoutedStreamClient,
} from "@/hooks/host/use-pool-tier";
import { OtherOriginCopyDeltaStreams } from "@/providers/other-origin-copy-delta-streams";
import {
  useViewReplicaPaintWithGeneration,
  type ViewReplicaPaint,
} from "@/lib/view-replica/view-replica-store";
import {
  notificationFeedReplicaAddress,
  notificationFeedReplicaService,
  rememberNotificationFeed,
  type NotificationFeedReplicaPage,
} from "@/lib/view-replica/notification-feed-replica";

/**
 * The cloud lane another peer serves (the pool), as the serving host's local
 * feed hears of it: delivering once that feed's snapshot has landed and while
 * it stays connected. When the serving host serves the cloud feed itself it
 * observes the lane, so nothing is reported. Read when the stream opens.
 */
function cloudLaneFromPeer(
  cloudFeedPeerHostId: string | null,
  streamHostId: string,
): HostNotificationsCloudLane {
  return cloudFeedPeerHostId === null || cloudFeedPeerHostId === streamHostId
    ? HOST_OBSERVED_CLOUD_LANE
    : POOL_CLOUD_LANE;
}

/** The host whose sign-in a cloud feed's auth error recovers. */
function cloudFeedRecoveryHostId(
  cloudFeedPeerHostId: string | null,
  streamHostId: string,
): string {
  return cloudFeedPeerHostId ?? streamHostId;
}

/**
 * Whether the selected feed mode paints the cloud copy (cloud mode). The
 * lanes report a copy version only then: a local-mode list never shows the
 * copy, and a delta against it would replace that list's whole-origin rows.
 */
let cloudCopyShown = false;
const cloudCopyShownListeners = new Set<() => void>();

function setCloudCopyShown(shown: boolean): void {
  if (cloudCopyShown === shown) return;
  cloudCopyShown = shown;
  for (const listener of [...cloudCopyShownListeners]) listener();
}

function shownCloudCopyVersion(): number | null {
  return cloudCopyShown
    ? useCloudNotificationsStore.getState().copyVersion
    : null;
}

function subscribeCloudLane(listener: () => void): () => void {
  const unsubscribeStore = useCloudNotificationsStore.subscribe(listener);
  cloudCopyShownListeners.add(listener);
  return () => {
    unsubscribeStore();
    cloudCopyShownListeners.delete(listener);
  };
}

const POOL_CLOUD_LANE: HostNotificationsCloudLane = {
  serving: () => selectCloudLaneServing(useCloudNotificationsStore.getState()),
  copyVersion: shownCloudCopyVersion,
  subscribe: subscribeCloudLane,
};

const HOST_OBSERVED_CLOUD_LANE: HostNotificationsCloudLane = {
  serving: () => null,
  copyVersion: shownCloudCopyVersion,
  subscribe: subscribeCloudLane,
};

export interface NotificationsSessionProviderProps {
  readonly children: ReactNode;
  /** The live per-window router owns this provider's toast navigation. */
  readonly navigate: NotificationNavigate;
}

interface FocusedNotificationScope {
  readonly originHostId: string | null;
  readonly entity: HostNotificationsEntityRef;
}

/**
 * Whether an upsert for `entity` arriving from `hostId` names the
 * notification scope the user is LOOKING AT right now - the only case the
 * feed handler's terminal-severity auto-consume may fire for. A null origin
 * on the active scope means "not host-bound", which any host may match.
 *
 * Coverage, not equality: `notificationEntityMatchesPresence` mirrors the host
 * emission service's suppression semantics, so an epic-level notification is
 * covered by any focused tile inside that epic while a chat-level one still
 * needs that chat in focus. A type predicate so the caller may read the scope
 * it just proved present.
 */
function upsertTargetsActiveEntity(
  activeEntity: FocusedNotificationScope | null,
  hostId: string,
  entity: HostNotificationsEntityRef,
): activeEntity is FocusedNotificationScope {
  if (activeEntity === null) return false;
  if (
    activeEntity.originHostId !== null &&
    activeEntity.originHostId !== hostId
  ) {
    return false;
  }
  return notificationEntityMatchesPresence(entity, activeEntity.entity);
}

function useNotificationsBellComputer(
  appServingHostId: string | null,
): HostDirectoryEntry | null {
  const computerEntry = useNotificationsServingHostEntry();
  const localEntry = useReactiveLocalHostEntry();
  return readProcessHostRpcTierPlan().pool === null ||
    localEntry !== null ||
    computerEntry?.hostId === appServingHostId
    ? computerEntry
    : null;
}

function useNotificationsFeedComposition(requestContextUserId: string | null) {
  const appServingHostId = useServingPeerHostId();
  const servingHostEntry = useNotificationsBellComputer(appServingHostId);
  const bellHostId = servingHostEntry?.hostId ?? null;
  const cloudOnly = appServingHostId === POOL_HOST_ID && bellHostId === null;
  const streamAuth = useStreamAuthRevalidator();
  const streamBinding = useHostStreamClientBindingFor(
    servingHostEntry,
    streamAuth,
  );
  // The binding effect can lag the selected entry by a render, and a
  // released client can still reach a shared live session. Match ownership
  // before using it for either negotiation or subscriptions.
  const servingOwnerIdentity = remoteAwareOwnerIdentityKey(
    servingHostEntry,
    requestContextUserId,
  );
  const servingStreamClient =
    streamBinding !== null &&
    servingOwnerIdentity !== null &&
    streamBinding.transportKey === servingOwnerIdentity
      ? streamBinding.client
      : null;
  // A whole-origin cloud schema cannot join a computer's local partition,
  // even if the manifest advertises the method. Route that leg to the pool
  // before deciding the mode, so recovery and replica paint follow the
  // transport this composition can actually open on.
  const computerCloudProjection = useStreamMethodSchemaVersionFor(
    servingStreamClient,
    "host.notifications.cloudFeed.subscribe",
  );
  const computerCloudSupport = useStreamMethodSupportFor(
    servingStreamClient,
    "host.notifications.cloudFeed.subscribe",
  );
  const cloudFeed = useRoutedStreamClient(
    "host.notifications.cloudFeed.subscribe",
    bellHostId,
    servingStreamClient,
    {
      userId: requestContextUserId,
      computerScope: "surface-computer",
      surfaceSupportsMethod:
        computerCloudSupport !== "unsupported" &&
        servesCloudNotificationPartition(computerCloudProjection),
    },
  );
  const cloudFeedStreamClient = cloudFeed.client;
  // The replica tier's copy of the cloud feed: painted by the body before
  // this session's first snapshot, and the version it was stored with
  // answers the mode's cloud-projection floor until the feed's own client
  // has negotiated (see `useNotificationFeedModeFor`).
  const replicaStatus = useAuthStore((state) => state.status);
  const replicaAccountId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const replicaFeed = useViewReplicaPaintWithGeneration(
    notificationFeedReplicaService,
    replicaAccountId === null || !admitsLocalPlane(replicaStatus)
      ? null
      : notificationFeedReplicaAddress(replicaAccountId, cloudFeed.peerHostId),
  );
  const cachedCloudFeedVersion = replicaFeed?.page.cloudFeedVersion ?? null;
  const negotiatedFeedMode = useNotificationFeedModeFor(
    servingStreamClient,
    cloudFeedStreamClient,
    { hostId: bellHostId, cloudOnly },
    cachedCloudFeedVersion,
  );
  const { mode: notificationFeedMode, settling: notificationFeedModeSettling } =
    useHeldNotificationFeedMode(negotiatedFeedMode, bellHostId);
  return {
    servingHostEntry,
    servingStreamClient,
    cloudFeed,
    cloudOnly,
    notificationFeedMode,
    notificationFeedModeSettling,
    replicaFeed,
  };
}

/**
 * Mounted inside the app shell post-auth. Opens the notifications stream as
 * soon as the user is signed in and tears it down on sign-out / token
 * expiry. On sign-out - and on transitions between two distinct signed-in
 * users - the local notifications replica is reset so the incoming user
 * does not see the previous user's entries.
 *
 * On a shell that has a local host, notifications always come from that
 * host (the G8 decision) - never from whichever host happens to be active in
 * a composer/tab elsewhere in the app. A shell with no local host at all
 * falls back to the bound host, because otherwise nothing would ever serve
 * it; that choice lives entirely in `useNotificationsServingHostEntry()`,
 * which is also where the reasoning for the fallback's gate lives.
 *
 * The computer's lanes bind through its own transient client. The pool can
 * carry the personal cloud partition when the bell computer cannot serve it
 * and the computer has the local partition floors. While the pool serves
 * without a bell computer, the pool's cloud feed opens alone.
 */
export function NotificationsSessionProvider(
  props: NotificationsSessionProviderProps,
): ReactNode {
  useEffect(() => installNotificationChimeAudioWarmup(), []);
  const runnerHost = useRunnerHostOrNull();
  // The shell's leave edge (the app backgrounded, the machine locked or
  // asleep) withdraws this window's focus claim before the OS suspends it, so
  // a turn that finishes after the person left still reaches their other
  // devices; the resume edge restores it, unless the machine woke behind its
  // lock screen. An audio interruption is not the person leaving.
  useEffect(() => {
    if (runnerHost === null) return undefined;
    const suspended = runnerHost.onSystemSuspended((cause) => {
      if (cause !== "interrupted") setAppSuspended(true);
    });
    const resumed = runnerHost.onSystemResumed((event) => {
      if (!event.screenLocked) setAppSuspended(false);
    });
    return () => {
      suspended.dispose();
      resumed.dispose();
      setAppSuspended(false);
    };
  }, [runnerHost]);
  const hostClient = useHostClient();
  const requestContextUserId = useRequestContextUserId(hostClient);
  const {
    servingHostEntry,
    servingStreamClient,
    cloudFeed,
    cloudOnly,
    notificationFeedMode,
    notificationFeedModeSettling,
    replicaFeed,
  } = useNotificationsFeedComposition(requestContextUserId);
  // The session body itself consumes the mode (through
  // `useNotificationReadActions`), and a component cannot read a context it
  // renders. So the outer shell owns the negotiation and the provider, and the
  // body sits underneath it - taking the entry and client as props so the
  // transient stream client is built exactly once.
  return (
    <NotificationFeedModeContext.Provider value={notificationFeedMode}>
      <NotificationFeedModeSettlingContext.Provider
        value={notificationFeedModeSettling}
      >
        {/* Beside the feeds it names arrivals for, so no arrival waits on a
            directory nothing is reading. */}
        <NotificationCloudFeedPeerContext.Provider value={cloudFeed.peerHostId}>
          <NotificationsSessionBody
            navigate={props.navigate}
            servingHostEntry={servingHostEntry}
            servingStreamClient={servingStreamClient}
            cloudFeed={cloudFeed}
            cloudOnly={cloudOnly}
            notificationFeedMode={notificationFeedMode}
            replicaFeed={replicaFeed}
          >
            {props.children}
          </NotificationsSessionBody>
        </NotificationCloudFeedPeerContext.Provider>
      </NotificationFeedModeSettlingContext.Provider>
    </NotificationFeedModeContext.Provider>
  );
}

interface RoomSubscription {
  readonly accountId: string | null;
  readonly snapshotAtOpen: { readonly schemaVersion: string } | null;
  readonly dispose: () => void;
}

interface NotificationsSessionBodyProps extends NotificationsSessionProviderProps {
  readonly servingHostEntry: HostDirectoryEntry | null;
  readonly servingStreamClient: IHostStreamClient<HostStreamRpcRegistry> | null;
  /** See `useNotificationFeedModeFor`'s `cloudFeedClient`. */
  readonly cloudFeed: RoutedStreamClient;
  /** The pool serves the app and no computer serves the notifications. */
  readonly cloudOnly: boolean;
  readonly notificationFeedMode: NotificationFeedMode;
  /** The replica tier's feed for this account, painted until a snapshot,
   * with the feed version it was stored with. */
  readonly replicaFeed: ViewReplicaPaint<NotificationFeedReplicaPage> | null;
}

function NotificationsSessionBody(
  props: NotificationsSessionBodyProps,
): ReactNode {
  const servingHostEntry = props.servingHostEntry;
  const servingStreamClient = props.servingStreamClient;
  const { client: cloudFeedStreamClient, peerHostId: cloudFeedPeerHostId } =
    props.cloudFeed;
  const cloudOnly = props.cloudOnly;
  // Already HELD across a client rebuild's `unknown` beat by the shell, so it
  // is the same value the mode context publishes to every other consumer.
  const notificationFeedMode = props.notificationFeedMode;
  useEffect(() => {
    setCloudCopyShown(notificationFeedMode === "cloud");
    return () => setCloudCopyShown(false);
  }, [notificationFeedMode]);
  // Unary acknowledgements share the stream's serving-host binding (the local
  // host where one exists, the bound host on a shell without one). The
  // app-wide effective host can still be unresolved when this stream opens.
  const servingHostClient = useHostClientFor(servingHostEntry);
  const hasServingHostClient = servingHostClient !== null;
  const servingHostId = servingHostEntry?.hostId ?? null;
  // Whether THIS connection can be asked for the local activity plane. Read
  // from the stream client's own manifest prediction rather than from any
  // frame, because the decision is made before a frame exists (see
  // `negotiatedActivityServesLocalOnly`).
  const activityStreamVersion = useStreamMethodSchemaVersionFor(
    servingStreamClient,
    "agent.activity.subscribe",
  );
  const activityServesLocalOnly = negotiatedActivityServesLocalOnly(
    activityStreamVersion,
  );
  const queryClient = useQueryClient();
  const completeIndicatorsReask = useMemo(
    () =>
      createCompleteNotificationIndicatorsReask(
        queryClient,
        COMPLETE_NOTIFICATION_INDICATORS_REASK_QUIET_MS,
      ),
    [queryClient],
  );
  useEffect(
    () => () => completeIndicatorsReask.dispose(),
    [completeIndicatorsReask],
  );
  const authService = useAuthService();
  const showNotification = useNotificationShow();
  const notifies = useNotificationNotifies();
  const { activate } = useNotificationActivationWithNavigate(props.navigate);
  const mergedActions = useNotificationReadActions();
  const windowsBridge = useWindowsBridge();
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  // The replica tier's copy of the cloud feed, painted before this session's
  // first snapshot so the list and the badge show what the person had while
  // the feed connects or cannot. Every relay reset (`sessionEpoch`) clears
  // the rows it painted, so it is applied again after each; and when the
  // replica stops admitting the page (the account refused, a confirmed write
  // above it) the rows it seeded go with it.
  const cloudSessionEpoch = useCloudNotificationsStore(
    (state) => state.sessionEpoch,
  );
  const replicaFeed = props.replicaFeed;
  useEffect(() => {
    const store = useCloudNotificationsStore.getState();
    if (replicaFeed === null || userId === null) store.revokeReplicaSeed();
    else {
      store.seedFromReplica({
        ...replicaFeed.page,
        accountId: userId,
        sourceGeneration: replicaFeed.sourceGeneration,
      });
    }
  }, [replicaFeed, cloudSessionEpoch, userId]);
  const roomRef = useRef<RoomSubscription | null>(null);
  const activityDisposerRef = useRef<(() => void) | null>(null);
  /** The host whose lane `activityDisposerRef` holds - the slice a verdict loss clears. */
  const activityStreamHostIdRef = useRef<string | null>(null);
  /**
   * Whether the lane `activityDisposerRef` holds was admitted by
   * `activityServesLocalOnly` - i.e. opened with `plane: "local-only"`, PINNED
   * at `agent.activity.subscribe@1.2`.
   *
   * A property of the SUBSCRIPTION, not of the method, exactly as
   * `tearDownCloudLanes` says of cloud membership: a verdict holder's lane
   * leaves the plane to the host and pins nothing, so it survives a capability
   * reading this one cannot.
   */
  const activityLanePinnedLocalOnlyRef = useRef(false);
  const hostDisposerRef = useRef<(() => void) | null>(null);
  const cloudDisposerRef = useRef<(() => void) | null>(null);
  // Set when a cloud-verdict loss closed the cloud lanes while the host lanes
  // stayed up. Distinguishes that half-open state from a normal one, which the
  // "is any lane open" reopen gate cannot tell apart on its own.
  const cloudLanesClosedByVerdictLossRef = useRef(false);
  // The stream client all notification streams were opened against. Stream
  // ownership follows the client instance: when the provider context serves a
  // different client (the app-wide liveness rebuild, or any same-identity
  // replacement), the old client's sessions are already dead, so the streams
  // must be torn down and reopened against the new client.
  const openedStreamClientRef =
    useRef<IHostStreamClient<HostStreamRpcRegistry> | null>(null);
  // The client the cloud lane was opened on, on the same ownership rule: the
  // server pool's in a build with one, so it can be replaced on its own.
  const openedCloudFeedClientRef =
    useRef<IHostStreamClient<HostStreamRpcRegistry> | null>(null);
  const previousStreamClientRef =
    useRef<IHostStreamClient<HostStreamRpcRegistry> | null>(
      servingStreamClient,
    );
  const previousServingHostIdRef = useRef<string | null>(servingHostId);
  // Start unset so an initially cloud-capable session also clears the legacy
  // local sources before opening its first relay stream.
  const previousFeedModeRef = useRef<NotificationFeedMode | null>(null);
  const [fallbackWindowId] = useState(createFallbackNotificationsWindowId);
  const windowId = windowsBridge?.windowId ?? fallbackWindowId;
  const markEntityReadMutation =
    useNotificationMarkEntityRead(servingHostClient);
  const markEntityRead = markEntityReadMutation.mutate;
  const activeEntityRef = useRef<FocusedNotificationScope | null>(null);
  const previousUnresolvedCloudRequestsRef = useRef<
    ReadonlyMap<string, CloudRequestToastIdentity>
  >(new Map());
  // Notification-feed delivery is independent from the live chat stream. A
  // newly observed row may describe an older turn that replicated late, so it
  // cannot causally consume a renderer-local transport failure. Seed every
  // completion into the durable replay ledger only; the live
  // `turn.completed` event acknowledges app-local failures at the chat-store
  // boundary where ordering is authoritative.
  const recordCompletions = useCallback(
    (
      inputs: ReadonlyArray<{
        readonly entry: HostNotificationCloudEntryV213;
        readonly originHostId: string;
        readonly semanticId: string;
      }>,
    ): void => {
      const observedAt = Date.now();
      useAppLocalNotificationsStore.getState().recordCompletions(
        inputs.flatMap(({ entry, originHostId, semanticId }) => {
          if (entry.severity !== "done") return [];
          const entity = notificationEntityFromHostEntry(entry);
          if (entity === null) return [];
          return [
            {
              originHostId,
              completion: {
                id: semanticId,
                occurrenceKey: occurrenceKeyForNotification({
                  feedId: semanticId,
                  createdAt: entry.updatedAt,
                  sourceRef: entry.sourceRef,
                }),
              },
              entity: null,
              observedAt,
            },
          ];
        }),
      );
    },
    [],
  );
  const removeObservedCompletions = useCallback(
    (originHostId: string, completionIds: ReadonlyArray<string>): void => {
      useAppLocalNotificationsStore
        .getState()
        .removeObservedCompletions(originHostId, completionIds);
    },
    [],
  );
  const onToastClick = useCallback(
    (row: MergedNotificationRow): void => {
      if (row.payload === null) return;
      activate({
        payload: row.payload,
        receivedAt: row.createdAt,
        feedId: row.feedId,
        originHostId: row.originHostId,
        onResult: activationResultHandler({
          row,
          feedId: row.feedId,
          surface: "toast",
          markAsRead: mergedActions.markAsRead,
          onSuccess: null,
        }),
      });
    },
    [activate, mergedActions],
  );
  const onToastClickRef = useRef(onToastClick);
  useEffect(() => {
    onToastClickRef.current = onToastClick;
  }, [onToastClick]);
  // The merged actions are rebuilt whenever any cloud mutation's state
  // changes. Reading the fan-out through a ref keeps the two cloud effects
  // below subscribed for the life of the mode instead of tearing down and
  // resubscribing on every in-flight mark-read - which would leave a window
  // where an arriving snapshot has no listener.
  const markCloudEntityReadRef = useRef(mergedActions.markEntityAsRead);
  useEffect(() => {
    markCloudEntityReadRef.current = mergedActions.markEntityAsRead;
  }, [mergedActions]);
  const markCloudEntityRead = useCallback(
    (scope: FocusedNotificationScope): void => {
      markCloudEntityReadRef.current(scope.originHostId, scope.entity);
    },
    [],
  );
  const consumeEntity = useCallback(
    (
      acknowledgementScope: FocusedNotificationScope,
      presenceEntity: HostNotificationsEntityRef,
    ): void => {
      // App-local rows are client-side state owned by neither feed, so this
      // half runs identically in both modes. Match them against the focused
      // presence, which can be narrower than an arriving Task-level row's
      // acknowledgement target.
      useAppLocalNotificationsStore
        .getState()
        .markEntityAsRead(
          acknowledgementScope.originHostId,
          presenceEntity,
          Date.now(),
        );
      // BOTH calls in mixed mode, and no early return between them. The host
      // feed is the exact local durable-home partition while the cloud fan-out
      // covers its complement, so each addresses rows the other cannot: an
      // early return after the cloud call left every local-homed row unread.
      //
      // The host-binding guard still applies to the local half. The v1 entity
      // RPC consumes ONE host's SQLite - the SERVING host's - so a tile bound
      // to another host must not acknowledge the same entity there.
      //
      // And the verdict gate applies to it too: the entity RPC has no `home`
      // selector, so it marks the host's WHOLE origin store - the cloud-home
      // replicas the host retains included - and a focus change from an
      // `unverified` session (still admitted to the host lane, feed mode
      // still `cloud`) would set markers the origin later reconciles upstream
      // as writes the withheld verdict never authorized. Same dispatch-time
      // read as every other whole-origin host write
      // (`hostOriginWriteAuthorized` in `merged-notifications.ts`).
      if (
        hasServingHostClient &&
        (acknowledgementScope.originHostId === null ||
          acknowledgementScope.originHostId === servingHostId) &&
        authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        markEntityRead(acknowledgementScope.entity);
      }
      if (notificationFeedMode === "cloud") {
        markCloudEntityRead(acknowledgementScope);
      }
    },
    [
      hasServingHostClient,
      servingHostId,
      markEntityRead,
      markCloudEntityRead,
      notificationFeedMode,
    ],
  );
  const consumeFocusedEntity = useCallback(
    (scope: FocusedNotificationScope): void => {
      consumeEntity(scope, scope.entity);
    },
    [consumeEntity],
  );
  const onPresenceChanged = useCallback(
    (frame: HostNotificationPresenceFrame, hostId: string): void => {
      if (servingHostId !== hostId) return;
      const nextEntity = frame.focused
        ? scopeFromFocusedPresence(readFocusedHostNotificationPresence())
        : null;
      const previousEntity = activeEntityRef.current;
      if (
        (nextEntity === null && previousEntity === null) ||
        (nextEntity !== null &&
          previousEntity !== null &&
          focusedNotificationScopesMatch(nextEntity, previousEntity))
      )
        return;
      activeEntityRef.current = nextEntity;
      if (nextEntity !== null) consumeFocusedEntity(nextEntity);
    },
    [servingHostId, consumeFocusedEntity],
  );
  const onFeedFrame = useCallback(
    (frame: HostNotificationsFeedFrame, hostId: string): void => {
      if (servingHostId !== hostId) return;
      dismissResolvedRequestNotificationToasts(
        resolvedRequestTargetFromHostFeedFrame(frame, hostId),
      );
      // `partitionSnapshot` is a `snapshot` for every purpose here: `@1.3`
      // defines it by extending the frozen `@1.2` snapshot, so it carries the
      // same `attention` / `recent` pages and only narrows WHICH rows they
      // hold. Omitting it would drop completion receipts for the whole local
      // partition on every mixed-mode session.
      if (frame.kind === "snapshot" || frame.kind === "partitionSnapshot") {
        invalidateNotificationIndicators(
          queryClient,
          hostId,
          servingHostClient,
        );
        recordCompletions(
          [...frame.attention.entries, ...frame.recent.entries].map(
            (entry) => ({
              entry,
              originHostId: hostId,
              semanticId: entry.id,
            }),
          ),
        );
        return;
      }
      // A copy delta replaces the host's rows whole, as a snapshot does.
      if (frame.kind === "copyDelta") {
        invalidateNotificationIndicators(
          queryClient,
          hostId,
          servingHostClient,
        );
        recordCompletions(
          frame.rows.map((entry) => ({
            entry,
            originHostId: hostId,
            semanticId: entry.id,
          })),
        );
        return;
      }
      if (frame.kind === "cleared" || frame.kind === "removed") {
        removeObservedCompletions(hostId, frame.removedIds);
        invalidateNotificationIndicators(
          queryClient,
          hostId,
          servingHostClient,
        );
        return;
      }
      if (frame.kind === "readStateChanged") {
        removeObservedCompletions(hostId, frame.removedIds);
        // A read-state frame can also carry retention `removedIds` for
        // unrelated rows the protocol has no entity refs for - full-invalidate
        // rather than leave those entities' indicators stale.
        if (frame.removedIds.length > 0) {
          invalidateNotificationIndicators(
            queryClient,
            hostId,
            servingHostClient,
          );
        } else {
          invalidateNotificationIndicatorsForEntities(
            queryClient,
            hostId,
            frame.entityRefs,
            servingHostClient,
          );
        }
        return;
      }
      const entity = notificationEntityFromHostEntry(frame.entry);
      removeObservedCompletions(hostId, frame.removedIds);
      // Same reasoning as above: a surviving upsert's `removedIds` can name
      // entities this frame carries no ref for.
      if (frame.removedIds.length > 0) {
        invalidateNotificationIndicators(
          queryClient,
          hostId,
          servingHostClient,
        );
      } else if (entity !== null) {
        invalidateNotificationIndicatorsForEntities(
          queryClient,
          hostId,
          [entity],
          servingHostClient,
        );
      }
      if (entity === null) return;
      recordCompletions([
        {
          entry: frame.entry,
          originHostId: hostId,
          semanticId: frame.entry.id,
        },
      ]);
      const activeEntity = activeEntityRef.current;
      if (!upsertTargetsActiveEntity(activeEntity, hostId, entity)) {
        return;
      }
      const isTerminalSeverity =
        frame.entry.severity === "done" || frame.entry.severity === "failure";
      if (!isTerminalSeverity) return;
      consumeEntity({ originHostId: hostId, entity }, activeEntity.entity);
    },
    [
      servingHostId,
      consumeEntity,
      recordCompletions,
      removeObservedCompletions,
      servingHostClient,
      queryClient,
    ],
  );
  const onHostStreamOpened = useCallback((): void => {
    activeEntityRef.current = null;
  }, []);

  const hostConnectionRef = useRef<HostConnectionLease | null>(null);

  const closeRoom = useCallback((): void => {
    const room = roomRef.current;
    roomRef.current = null;
    room?.dispose();
  }, []);

  const closeFeedAndActivityStreams = useCallback((): void => {
    if (activityDisposerRef.current !== null) {
      const disposer = activityDisposerRef.current;
      activityDisposerRef.current = null;
      disposer();
    }
    activityStreamHostIdRef.current = null;
    activityLanePinnedLocalOnlyRef.current = false;
    if (hostDisposerRef.current !== null) {
      const disposer = hostDisposerRef.current;
      hostDisposerRef.current = null;
      disposer();
    }
    if (cloudDisposerRef.current !== null) {
      const disposer = cloudDisposerRef.current;
      cloudDisposerRef.current = null;
      disposer();
    }
  }, []);

  const tearDown = useCallback((): void => {
    openedStreamClientRef.current = null;
    closeRoom();
    closeFeedAndActivityStreams();
    const lease = hostConnectionRef.current;
    hostConnectionRef.current = null;
    lease?.release();
  }, [closeRoom, closeFeedAndActivityStreams]);

  // The CLOUD-AUTHORIZED lanes: the per-user Notifications room
  // (collaboration), the cloud feed relay, and the agent-activity stream as it
  // was OPENED. All three carry the account's server-side data, so all three
  // are a cloud CAPABILITY and may only run while a `/api/v3/user` verdict is
  // held.
  //
  // Activity's membership is a property of the SUBSCRIPTION, not of the
  // method: a stream opened with `plane: "local-only"` reads this machine's
  // own tracker and is not in this set at all. Every stream this function can
  // find was opened by a verdict holder (that is the only cohort that opens
  // one with the plane left to the host), so closing it unconditionally is
  // right - but see `settleCloudVerdictEdge` for the reopen that has to
  // follow on a connection that can be asked for the local plane.
  //
  // The host notification lane (`hostDisposerRef`) is deliberately untouched.
  // It is this machine's own notifications - local-plane truth an unverified
  // session still has every right to, and closing it is the local-first
  // regression this whole ticket exists to prevent.
  const tearDownCloudLanes = useCallback((): void => {
    closeRoom();
    if (cloudDisposerRef.current !== null) {
      const disposer = cloudDisposerRef.current;
      cloudDisposerRef.current = null;
      disposer();
    }
    if (activityDisposerRef.current !== null) {
      const disposer = activityDisposerRef.current;
      activityDisposerRef.current = null;
      disposer();
    }
    // The stream's own disposer keeps `byEpic` on purpose: a same-host client
    // swap or a reopenable close is a RECONNECT, and the replacement epoch's
    // first frame reconciles the snapshot. This close is not one. The lane
    // stays shut until the verdict returns and nothing refreshes the slice
    // meanwhile, so an agent the last frame reported as working would spin -
    // and keep answering "running" to the command palette - for as long as the
    // session stays unverified. The slice goes with the lane; the regain edge
    // reopens it and the new epoch's frame repopulates it.
    const activityHostId = activityStreamHostIdRef.current;
    activityStreamHostIdRef.current = null;
    activityLanePinnedLocalOnlyRef.current = false;
    if (activityHostId !== null) {
      useAgentActivityStore.getState().resetHost(activityHostId);
    }
  }, [closeRoom]);

  /**
   * Same recovery contract as `EpicSessionProvider`: an `UNAUTHORIZED`
   * terminal close means the host could not accept the current context
   * bearer, so re-validate against AuthnV3 and let the cascade either rotate
   * the credentials (transient) or tear the session down via sign-out.
   *
   * Hoisted to the component so the activity lane's two openers hand the
   * stream the SAME handler; it was previously local to the session opener,
   * which is the only place that needed it.
   */
  const onStreamAuthError = useCallback((): void => {
    void authService.revalidateCurrentContext();
  }, [authService]);

  /**
   * THE place the agent-activity lane is opened. Two callers reach it - the
   * session opener below and the cloud-verdict LOSS edge - and it exists as
   * one function because "which plane may this session ask for" is exactly
   * the decision that must not be made twice.
   *
   * Two admissions, and they are different facts:
   *  - a verdict holder opens on the released line with the plane left to the
   *    host, exactly as before this selector existed;
   *  - a session with no verdict opens ONLY where this connection negotiated
   *    `agent.activity.subscribe@1.2`, and then asks for `local-only`, so the
   *    host reads its own tracker and acquires no cloud room.
   *
   * The plane is derived from the SAME `cloudAuthorized` the admission is, so
   * there is no path that admits an unverified session and then opens it with
   * the plane left to the host.
   *
   * Idempotent on the lane's own ref: the loss edge runs inside an effect that
   * also reaches the opener, and a second open would leave the first session
   * unreferenced and unclosable.
   */
  const openActivityLane = useCallback(
    (cloudAuthorized: boolean): void => {
      if (activityDisposerRef.current !== null) return;
      // BOTH admissions, in the opener rather than at its call sites. The
      // cloud-verdict loss edge calls this from the top of the reopen effect,
      // ABOVE that effect's own `admitsLocalPlane` guard - so without this
      // line a `signing-in` session (which holds no plane at all, and whose
      // verdict is also `false`) opened a lane for the instant before the
      // guard below tore it down again. Caught by the suspension test, which
      // counts subscriptions rather than final state.
      if (!admitsLocalPlane(status)) return;
      if (!cloudAuthorized && !activityServesLocalOnly) return;
      const lease = hostConnectionRef.current;
      const streamHostId = servingHostId;
      if (lease === null || servingStreamClient === null) return;
      if (streamHostId === null) return;
      // The lease and the serving host are read from two places that move on
      // different edges. The verdict-loss caller runs at the TOP of the main
      // effect, before that effect's host-switch teardown releases the lease -
      // so on a pass where the serving host changed AND the verdict was lost,
      // the lease still belongs to the departed host. Opening on it would
      // drive the new host's stream with the old host's reconnect engine and
      // retire the wrong host's epoch health on close. Refusing here is safe:
      // the teardown below the caller runs on this same pass and the session
      // opener reopens the lane against a lease acquired for the new host.
      if (lease.hostId !== streamHostId) return;
      activityDisposerRef.current = openAgentActivityStream({
        hostId: streamHostId,
        reconnectEngine: lease.reconnect,
        wsStreamClient: servingStreamClient,
        onAuthError: signInRecoveryForStream(streamHostId, onStreamAuthError),
        plane: cloudAuthorized ? null : "local-only",
      });
      activityStreamHostIdRef.current = streamHostId;
      activityLanePinnedLocalOnlyRef.current = !cloudAuthorized;
    },
    [
      activityServesLocalOnly,
      servingHostId,
      servingStreamClient,
      onStreamAuthError,
      status,
    ],
  );

  /**
   * THE wake edge for a pinned activity lane whose capability went away and
   * came back, including recovery on the same client and principal.
   *
   * A local-only lane is pinned at `agent.activity.subscribe@1.2`. The
   * capability that admits it is read at RENDER, from this connection's
   * negotiated manifest, and the host PROCESS behind a stable host id can be
   * replaced between that read and the frame. When it is replaced by a build
   * without the minor, the pinned session is refused `INCOMPATIBLE` - and it
   * is correctly never retried on a timer (`isReopenableHostStreamClose`
   * excludes it, because a version skew does not heal on a clock).
   *
   * What it DOES heal on is the capability coming back, and nothing acted on
   * that: the lane's disposer stayed non-null, `openActivityLane`'s idempotence
   * guard refused every later reopen, and agent activity was gone for the life
   * of the session even after the host was serving `@1.2` again.
   *
   * So the intent is retained rather than the handle: when the admission this
   * lane was opened under is no longer true, close THIS lane and clear its
   * handle, which puts the ordinary opener back in charge - it fires from the
   * main effect the moment `activityServesLocalOnly` flips back, because that
   * value is one of `openActivityLane`'s own dependencies.
   *
   * Three things it deliberately does NOT do:
   *  - it does not touch the host or cloud lanes. This is one method's version
   *    verdict, not a session event, and tearing the sibling feed down would
   *    make a recoverable skew look like a disconnect.
   *  - it does not reset the activity slice. Unlike the verdict-loss close in
   *    `tearDownCloudLanes`, this lane is expected back, and its next epoch's
   *    first frame reconciles `byEpic` the way a reconnect's does. Blanking it
   *    here would spin every running agent for the length of the skew.
   *  - it does not schedule anything. There is no timer here by design; the
   *    manifest read is the signal.
   *
   * Scoped to the lane actually held: a verdict holder's lane pins no minor and
   * is not this one (`activityLanePinnedLocalOnlyRef`), and a lane belonging to
   * a host this render no longer serves is the host-switch teardown's business,
   * not this edge's.
   */
  useEffect(() => {
    if (activityDisposerRef.current === null) return;
    if (!activityLanePinnedLocalOnlyRef.current) return;
    if (activityStreamHostIdRef.current !== servingHostId) return;
    if (activityServesLocalOnly) return;
    const disposer = activityDisposerRef.current;
    activityDisposerRef.current = null;
    activityStreamHostIdRef.current = null;
    activityLanePinnedLocalOnlyRef.current = false;
    disposer();
  }, [activityServesLocalOnly, servingHostId]);

  // The relay session's rows and its view-consumption bookkeeping are one
  // unit of ownership: the driver holds an in-flight claim and a retry timer
  // that would otherwise outlive the snapshot they were derived from and fire
  // against the next session's feed.
  const resetCloudRelaySession = useCallback((): void => {
    previousUnresolvedCloudRequestsRef.current = new Map();
    useCloudNotificationsStore.getState().reset();
    resetCloudEntityReadDriver();
  }, []);

  // Identity/sign-out owns the full reset: every user-owned replica (host,
  // collaboration) is cleared so the incoming user never sees the prior
  // user's entries.
  const resetIdentityReplica = useCallback((): void => {
    activeEntityRef.current = null;
    resetNotificationRequestToastTracking();
    useNotificationsStore.getState().reset();
    useAgentActivityStore.getState().reset();
    useHostNotificationsStore.getState().reset();
    resetCloudRelaySession();
    clearNotificationIndicatorCaches(queryClient);
  }, [queryClient, resetCloudRelaySession]);

  // A lost binding, a replacement stream client, or a serving-host switch for
  // the same account starts a new relay session: a new ownership epoch,
  // non-authoritative until its own snapshot lands. The rows and account
  // overlays stay until that snapshot replaces or settles them, so a reconnect
  // or host move neither blanks the list nor lets a lagging peer resurrect a
  // confirmed mutation.
  const retainCloudRelayRows = useCallback((): void => {
    useCloudNotificationsStore.getState().retainRowsForNewSession();
    resetCloudEntityReadDriver();
  }, []);

  // A host switch only invalidates host-owned truth. Collaboration/system
  // rows and the account-scoped cloud copy survive the swap untouched; a
  // cloud-to-local capability downgrade still resets the cloud lane below.
  const resetHostReplica = useCallback(
    (departedHostId: string): void => {
      activeEntityRef.current = null;
      useHostNotificationsStore.getState().reset();
      // Scoped to the slice that actually departed. The map holds a slice per
      // host, so the old whole-map reset erased still-open REMOTE streams'
      // activity whenever any slice happened to be local-served (and kept the
      // departed slice when it was not). Those remote streams do not resend
      // their state merely because this store was cleared, so running agents
      // vanished - or a dead host's agents lingered - until the next frame.
      useAgentActivityStore.getState().resetHost(departedHostId);
      retainCloudRelayRows();
      clearNotificationIndicatorCaches(queryClient);
    },
    [queryClient, retainCloudRelayRows],
  );

  // The host replica alone, for a change of PROJECTION rather than of host.
  // Deliberately narrower than `resetHostReplica`: the agent-activity slice is
  // keyed by host and says nothing about notification home partitions, so
  // wiping it here would blank running agents for a feed-mode flip. The
  // indicator caches DO go, because their `home` selector moves with the mode.
  const resetHostProjection = useCallback((): void => {
    activeEntityRef.current = null;
    useHostNotificationsStore.getState().reset();
    clearNotificationIndicatorCaches(queryClient);
  }, [queryClient]);

  /**
   * Reconcile the open lanes with the CLOUD VERDICT.
   *
   * Two different ways to lose the verdict, and only one of them was handled.
   * A genuine sign-out fires `useAuthIdentityTransition`'s `signedOut`, so
   * `onAuthTransition` has already torn everything down. A DEMOTION to
   * `unverified` fires nothing at all: the identity is continuous (same
   * account, same `userId`, still admitted to the local plane), which is right
   * for the account-scoped stores and wrong for the lanes. The cloud verdict is
   * withdrawn, so the cloud-authorized lanes are spending a capability this
   * session no longer holds. Nothing else closes them - `signedOut` never
   * fires, and remote-session retirement cannot reach a stream running on the
   * LOCAL serving host's transport.
   *
   * Losing the verdict is an EDGE, not a state, and this is deliberately no
   * longer a STOP. Stopping the caller read as "there is nothing left to do",
   * which is only true of a session that had already opened its lanes. A cold
   * start admitted straight to `unverified` has opened none, so the stop left
   * the LOCAL lane - host notifications - shut for the entire unverified
   * period, withholding exactly the local-plane truth this state exists to
   * preserve. The caller runs on and `openForCurrentUser` withholds the cloud
   * lanes instead, so the withholding happens where lanes are opened rather
   * than before any of them can open.
   *
   * Latching the loss on the ref keeps the teardown on the transition:
   * `resetCloudRelaySession` discards a relay session's rows and its read
   * driver, and re-running that on every later pass of a state that never
   * opened one is work with no edge behind it.
   *
   * Regaining the verdict needs its own handling because the reopen gate asks
   * only whether ANY lane is open, and the local lanes never closed - so it
   * would leave the cloud lanes shut forever. A full teardown rather than a
   * partial reopen: `openForCurrentUser` opens a lane SET rather than
   * reconciling lane by lane, so reopening over live local lanes would
   * double-subscribe them. The local lanes blip for one pass on the regain edge
   * only, and the replica is kept - the re-landed snapshot merges into the same
   * doc.
   */
  const settleCloudVerdictEdge = useCallback(
    (isAuthorized: boolean): void => {
      if (!isAuthorized) {
        if (cloudLanesClosedByVerdictLossRef.current) return;
        cloudLanesClosedByVerdictLossRef.current = true;
        tearDownCloudLanes();
        resetCloudRelaySession();
        // The lane set to CLOSE is unchanged: the open activity stream was
        // opened by a verdict holder with the plane left to the host, so it is
        // a cloud lane and it goes. What is new is that something may take its
        // place - on a connection that negotiated the `local-only` selector,
        // the same lane reopens reading this machine's own tracker.
        //
        // Reopened HERE and not by the effect's `anyStreamOpen` gate, which
        // this transition cannot reach: the host notification lane
        // deliberately survives a verdict loss, so "no lane is open" is false
        // and the gate calls nothing. Routed through the one activity opener
        // so this does not become a second place that decides the plane, and
        // deliberately touching NOTHING else - the local lane must come
        // through a demotion with no close and no re-subscription, which is
        // the invariant this provider's tests pin most explicitly.
        openActivityLane(false);
        return;
      }
      if (!cloudLanesClosedByVerdictLossRef.current) return;
      cloudLanesClosedByVerdictLossRef.current = false;
      tearDown();
    },
    [tearDown, tearDownCloudLanes, resetCloudRelaySession, openActivityLane],
  );

  // A disconnect (IPC drop / host restart) is not a truth reset: rendered
  // host rows and cursors stay put, and only the exact summary degrades to
  // unknown until a fresh atomic snapshot lands on reconnect.
  const markHostReplicaDisconnected = useCallback((): void => {
    activeEntityRef.current = null;
    useHostNotificationsStore.getState().setConnectionStatus("connecting");
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    markAgentActivityReconnecting();
  }, []);

  // StrictMode mounts, cleans up, then re-mounts effects. Returning Zustand's
  // unsubscribe means exactly one live app-local listener survives that cycle;
  // it always reads the current ref and callback rather than a stale snapshot.
  useEffect(() => {
    return useAppLocalNotificationsStore.subscribe((state, previous) => {
      const activeEntity = activeEntityRef.current;
      if (activeEntity === null) return;
      const hasUnreadArrivalForActiveEntity = Object.values(state.byId).some(
        (entry) => {
          if (entry.readAt !== null) return false;
          const prior = Object.hasOwn(previous.byId, entry.id)
            ? previous.byId[entry.id]
            : null;
          const isNewUnreadOccurrence = prior === null || prior.readAt !== null;
          const entity = notificationEntityFromPayload(entry.payload);
          return (
            isNewUnreadOccurrence &&
            (entry.originHostId ?? null) === activeEntity.originHostId &&
            entity !== null &&
            notificationEntityMatchesPresence(entity, activeEntity.entity)
          );
        },
      );
      if (hasUnreadArrivalForActiveEntity) {
        consumeFocusedEntity(activeEntity);
      }
    });
  }, [consumeFocusedEntity]);

  // TRIGGER 1 (cloud) - presence change.
  //
  // Local mode learns "the user is looking at X" from host presence frames,
  // and neither local stream is opened in cloud mode. But those frames are
  // built from state this renderer already owns: the canvas store and
  // document focus.
  // `readFocusedHostNotificationPresence` is literally
  // the function the outgoing frame is composed from, and
  // `subscribeHostNotificationPresence` already watches exactly the inputs
  // that can change it. Reading it directly is the same signal one hop
  // earlier - no stream reopened to be told what this window already knows.
  useEffect(() => {
    if (notificationFeedMode !== "cloud") return;
    const evaluate = (): void => {
      const nextEntity = scopeFromFocusedPresence(
        readFocusedHostNotificationPresence(),
      );
      const previousEntity = activeEntityRef.current;
      if (
        (nextEntity === null && previousEntity === null) ||
        (nextEntity !== null &&
          previousEntity !== null &&
          focusedNotificationScopesMatch(nextEntity, previousEntity))
      )
        return;
      activeEntityRef.current = nextEntity;
      if (nextEntity !== null) consumeFocusedEntity(nextEntity);
    };
    evaluate();
    return subscribeHostNotificationPresence(evaluate);
  }, [notificationFeedMode, consumeFocusedEntity]);

  // TRIGGER 2 (cloud) - a row arriving for the entity already in view.
  //
  // The local counterpart is the terminal-severity branch of `onFeedFrame`.
  // Cloud rows arrive only as whole snapshots, so the equivalent is to
  // re-evaluate consumption whenever the row set changes. The severity filter
  // and the convergence guard both live in the fan-out itself, which writes
  // nothing when it has no targets - so this cannot drive a mark -> snapshot
  // -> mark loop, and a server that never takes the marker still gets at most
  // one request per entry per session.
  useEffect(() => {
    if (notificationFeedMode !== "cloud") return;
    return useCloudNotificationsStore.subscribe((state, previous) => {
      if (state.rows === previous.rows) return;
      const activeEntity = activeEntityRef.current;
      if (activeEntity === null) return;
      markCloudEntityRead(activeEntity);
    });
  }, [notificationFeedMode, markCloudEntityRead]);

  // Dismiss resolved or hidden `request.opened` toasts from the accepted
  // copy-delta plane across both the serving host and other origins, honoring
  // `host-copy-delta`'s copy-version and origin acceptance gates.
  useEffect(() => {
    let lastPlane: NotificationHostPlane | null = null;
    const evaluate = (): void => {
      const plane = getNotificationHostPlane();
      if (plane === lastPlane) return;
      lastPlane = plane;
      dismissResolvedRequestNotificationToasts(
        resolvedRequestTargetFromAcceptedPlane(
          useCloudNotificationsStore.getState().rows,
          plane,
          servingHostId,
        ),
      );
    };
    evaluate();
    const unsubscribeHost = useHostNotificationsStore.subscribe(evaluate);
    const unsubscribeCloud = useCloudNotificationsStore.subscribe(evaluate);
    return () => {
      unsubscribeHost();
      unsubscribeCloud();
    };
  }, [servingHostId]);

  /**
   * `cloudAuthorized` is the CLOUD VERDICT, threaded in rather than read here
   * so the whole lane set is decided in one place. `false` withholds the three
   * cloud-authorized lanes - the per-user Notifications room, the cloud feed
   * relay and the agent-activity stream, the same set `tearDownCloudLanes`
   * closes - and opens the host notification lane regardless. An `unverified`
   * session is admitted to the local plane and holds no cloud capability, so
   * its host notifications must open while its account-backed lanes stay
   * shut.
   *
   * Agent activity is the one lane in that set whose membership is now
   * NEGOTIATED rather than fixed. `agent.activity.subscribe` lets the host
   * pick the plane, and when it picks the cloud union the host acquires a
   * per-user Notifications room on the retained bearer - so on a host that
   * cannot be told otherwise, an unverified session still opens nothing.
   *
   * `@1.2` is what lets it be told otherwise: the open request carries
   * `plane: "local-only"`, the host serves its own tracker, no cloud room is
   * acquired, and the unverified cohort gets back the activity of the agents
   * running on the very machine it is talking to.
   *
   * The gate is the NEGOTIATED minor, not the host's own plane selection.
   * Those are different facts: a host's default plane is its own business
   * (the host tree moved to local-first, then to a merged view that serves
   * its own agents at once and still acquires the room for the others), but
   * nothing on the wire says which, and `servedBy` reports the choice only
   * after the room it was gating has already been acquired. This comment
   * previously asserted the host selection itself - it had gone stale, and
   * the stale sentence was the stated reason for withholding the lane.
   */
  // The cloud feed's lane: the account's feed, on the client it routes to.
  // Shared by both compositions so each opens it the same way.
  const openCloudFeedLane = useCallback(
    (
      reconnect: HostReconnectEngine,
      cloudClient: IHostStreamClient<HostStreamRpcRegistry>,
      accountId: string,
      onAuthError: (() => void) | null,
    ): void => {
      openedCloudFeedClientRef.current = cloudClient;
      // The account this feed opened under. Another window's sign-in
      // projects a new user straight over this one, and this stream is
      // torn down only by the effect that render runs: a frame delivered
      // before then belongs to the account that left.
      cloudDisposerRef.current = openCloudNotificationsStream(
        reconnect,
        cloudClient,
        accountId,
        onAuthError,
        ({ rows, arrivals }) => {
          const currentAccountId =
            useAuthStore.getState().contextMetadata?.userId ?? null;
          if (currentAccountId !== accountId) return;
          const cloudRequestResolution = reconcileCloudResolvedRequests(
            rows,
            previousUnresolvedCloudRequestsRef.current,
          );
          previousUnresolvedCloudRequestsRef.current =
            cloudRequestResolution.nextUnresolved;
          dismissResolvedRequestNotificationToasts(
            cloudRequestResolution.resolvedTarget,
          );
          const accepted = useCloudNotificationsStore.getState();
          if (accepted.summary !== null && accepted.version !== null) {
            rememberNotificationFeed({
              accountId,
              servingHostId: cloudFeedPeerHostId,
              page: {
                rows,
                summary: accepted.rawSnapshot?.summary ?? accepted.summary,
                cloudFeedVersion: cloudClient.getMethodSchemaVersion(
                  "host.notifications.cloudFeed.subscribe",
                ),
              },
              version: accepted.version,
            });
          }
          recordCompletions(
            rows.map((row) => ({
              entry: row.entry,
              originHostId: row.originHostId,
              semanticId: row.entryId,
            })),
          );
          completeIndicatorsReask.schedule();
          void displayCloudSnapshotArrivals(arrivals, {
            showNotification,
            playChime: playNotificationChime,
            onToastClick: (row) => onToastClickRef.current(row),
            notifies,
          }).catch(() => {
            // The feed remains authoritative if presentation fails.
          });
        },
      );
    },
    [
      cloudFeedPeerHostId,
      recordCompletions,
      completeIndicatorsReask,
      showNotification,
      notifies,
    ],
  );

  // THE CLOUD-ONLY COMPOSITION: the pool serves the app and no computer serves
  // this window's notifications, so the account's cloud feed opens alone on
  // the peer it routes to - no host lane, no host presence fallback, nothing a
  // computer would answer. With a computer serving, `openForCurrentUser` runs
  // exactly as before the pool.
  const openCloudOnly = useCallback(
    (settledFeedMode: NotificationFeedMode, cloudAuthorized: boolean): void => {
      const openedAccountId =
        useAuthStore.getState().contextMetadata?.userId ?? null;
      if (
        !cloudOnly ||
        settledFeedMode !== "cloud" ||
        !cloudAuthorized ||
        openedAccountId === null ||
        cloudFeedStreamClient === null ||
        cloudFeedPeerHostId === null
      ) {
        return;
      }
      const peerConnection = acquireHostConnection(cloudFeedPeerHostId);
      hostConnectionRef.current = peerConnection;
      openedStreamClientRef.current = null;
      openCloudFeedLane(
        peerConnection.reconnect,
        cloudFeedStreamClient,
        openedAccountId,
        signInRecoveryForStream(cloudFeedPeerHostId, onStreamAuthError),
      );
    },
    [
      cloudOnly,
      cloudFeedStreamClient,
      cloudFeedPeerHostId,
      onStreamAuthError,
      openCloudFeedLane,
    ],
  );

  // Hosts that move collaboration notifications onto the cloud feed stop
  // advertising `notifications.subscribe`. Skip opening the legacy room stream
  // when the serving host declares it unsupported, and dispose it if that
  // capability settles after the initial open.
  const legacyNotificationsRoomSupport = useStreamMethodSupportFor(
    servingStreamClient,
    "notifications.subscribe",
  );
  const opensLegacyNotificationsRoom =
    getNotificationsStreamFactoryOverride() !== null ||
    legacyNotificationsRoomSupport !== "unsupported";

  useEffect(() => {
    if (opensLegacyNotificationsRoom || roomRef.current === null) return;
    closeRoom();
    useNotificationsStore.getState().reset();
  }, [closeRoom, opensLegacyNotificationsRoom]);

  const openLegacyNotificationsRoom = useCallback(
    (settledFeedMode: NotificationFeedMode, cloudAuthorized: boolean): void => {
      if (!opensLegacyNotificationsRoom || roomRef.current !== null) return;
      if (!cloudAuthorized || servingHostId === null) return;
      const hostConnection = hostConnectionRef.current;
      if (hostConnection === null) return;
      const override = getNotificationsStreamFactoryOverride();
      if (override === null && servingStreamClient === null) return;
      const openedAccountId =
        useAuthStore.getState().contextMetadata?.userId ?? null;
      const shouldOpen =
        (settledFeedMode === "cloud" &&
          openedAccountId !== null &&
          cloudFeedStreamClient !== null) ||
        settledFeedMode === "local";
      if (!shouldOpen) return;
      const onAuthError = signInRecoveryForStream(
        servingHostId,
        onStreamAuthError,
      );
      const createNotificationsStream: NotificationsStreamClientFactory = (
        callbacks: NotificationsStreamCallbacks,
      ) => {
        if (override !== null) {
          return override(callbacks);
        }
        if (servingStreamClient === null) {
          throw new Error(
            "NotificationsSessionProvider: serving host stream client missing at open time.",
          );
        }
        return new NotificationsStreamClient({
          wsStreamClient: servingStreamClient,
          callbacks,
        });
      };
      roomRef.current = {
        accountId: openedAccountId,
        snapshotAtOpen: useNotificationsStore.getState().snapshotMeta,
        dispose: openNotificationsStream(
          hostConnection.reconnect,
          createNotificationsStream,
          onAuthError,
        ),
      };
    },
    [
      opensLegacyNotificationsRoom,
      servingHostId,
      servingStreamClient,
      cloudFeedStreamClient,
      onStreamAuthError,
    ],
  );

  const openForCurrentUser = useCallback(
    (settledFeedMode: NotificationFeedMode, cloudAuthorized: boolean): void => {
      const openedAccountId =
        useAuthStore.getState().contextMetadata?.userId ?? null;
      if (servingHostId === null) {
        openCloudOnly(settledFeedMode, cloudAuthorized);
        return;
      }
      if (
        getNotificationsStreamFactoryOverride() === null &&
        servingStreamClient === null
      ) {
        return;
      }
      const streamHostId = servingHostId;
      // For a stream that presented the sign-in only: the serving host's lanes present a host-only
      // token.
      const onAuthError = signInRecoveryForStream(
        streamHostId,
        onStreamAuthError,
      );
      const cloudFeedOnAuthError = signInRecoveryForStream(
        cloudFeedRecoveryHostId(cloudFeedPeerHostId, streamHostId),
        onStreamAuthError,
      );
      // ONE reconnect policy for this host, handed to every stream opened
      // below (redesign P4.1). This is the single
      // wiring point for all of them, which is exactly why the acquisition
      // belongs here: each store constructing its own scheduler was the
      // scattered ownership the consolidation removes. Each store still opens
      // its OWN lane off it, so their backoffs stay independent.
      const hostConnection =
        hostConnectionRef.current ?? acquireHostConnection(streamHostId);
      hostConnectionRef.current = hostConnection;
      const reconnect = hostConnection.reconnect;
      openedStreamClientRef.current = servingStreamClient;
      // Host-selected activity planes (#906) replaced the notifications-room
      // awareness reader that used to carry agent-activity presence, and moved
      // it out of the cloud-only branch.
      //
      // ONE stream, on the SERVING transport, in every mode - never a fan-out
      // over the hosts of open epics. `agent.activity.subscribe` is the only
      // renderer-facing activity stream and the host picks the view behind it;
      // when that view is the cloud union it already carries other hosts'
      // agents, and `servedBy` on each frame is what the renderer consumes.
      // Opening a transport per host would be the renderer rebuilding the
      // cross-host union the subsystem reserves to the host.
      //
      // `streamHostId` here is a CONNECTION label, not attribution: the store
      // buckets a stream's whole payload under it, and `selectEpicAgentActivity`
      // reads `byHost.values()` and merges per EPIC, never reporting an agent
      // as belonging to the bucket's host.
      //
      // Both admissions and the plane they imply live in `openActivityLane`,
      // which the cloud-verdict loss edge also calls. Reached here with the
      // host connection lease already stored on `hostConnectionRef`, which is
      // what that opener reads for its reconnect policy.
      openActivityLane(cloudAuthorized);
      // The account room can serve in either mode. Its admission is
      // independent of the host feed's home partition.
      openLegacyNotificationsRoom(settledFeedMode, cloudAuthorized);
      if (
        settledFeedMode === "cloud" &&
        cloudAuthorized &&
        openedAccountId !== null &&
        cloudFeedStreamClient !== null
      ) {
        openCloudFeedLane(
          reconnect,
          cloudFeedStreamClient,
          openedAccountId,
          cloudFeedOnAuthError,
        );
      }
      // `upgrade-required` describes the CLOUD feed alone - this host speaks a
      // notifications minor the cloud lane needs and cannot supply. It says
      // nothing about the host's own feed, so it marks the cloud store
      // unavailable and falls through rather than returning.
      if (settledFeedMode === "upgrade-required") {
        useCloudNotificationsStore.getState().setConnectionState("unavailable");
      }
      if (
        hostDisposerRef.current === null &&
        getNotificationsStreamFactoryOverride() === null &&
        servingStreamClient !== null
      ) {
        hostDisposerRef.current = openHostNotificationsStream(
          reconnect,
          servingStreamClient,
          onAuthError,
          {
            windowId,
            now: () => Date.now(),
            displayChannelEmission: (entries) => {
              void displayHostChannelEmission(
                entries,
                {
                  showNotification,
                  playChime: playNotificationChime,
                  onToastClick: (row) => onToastClickRef.current(row),
                  notifies,
                },
                streamHostId,
              ).catch(() => {
                // The feed remains authoritative if presentation fails.
              });
            },
            onFeedFrame: (frame) => onFeedFrame(frame, streamHostId),
            onPresenceChanged: (frame) =>
              onPresenceChanged(frame, streamHostId),
            onStreamOpened: onHostStreamOpened,
            cloudLane: cloudLaneFromPeer(cloudFeedPeerHostId, streamHostId),
            role: { kind: "notificationHost", hostId: streamHostId },
          },
        );
      }
    },
    [
      servingStreamClient,
      openLegacyNotificationsRoom,
      cloudFeedStreamClient,
      cloudFeedPeerHostId,
      openCloudOnly,
      openCloudFeedLane,
      servingHostId,
      windowId,
      showNotification,
      notifies,
      onFeedFrame,
      onPresenceChanged,
      onHostStreamOpened,
      // Read at the activity-lane open below (hoisted to `onAuthError`), so it
      // belongs here. It is a `useCallback` memoized on `authService` alone,
      // so its identity moves exactly when the auth service does and never on
      // its own; nothing else in this callback reads the service directly.
      onStreamAuthError,
      // CALLED at the activity-lane open above, so it belongs here. Omitting
      // it did not merely risk staleness in the abstract: this callback then
      // captures whichever `openActivityLane` existed when the OTHER deps last
      // changed, and a retained-principal transition (`signing-in` back to
      // `signed-in` for the same account) changes none of them - so the host
      // feed reopens while the captured lane opener still holds the
      // `signing-in` reading and agent activity never comes back.
      //
      // `activityServesLocalOnly` is deliberately NOT listed beside it, and
      // that is the same argument rather than an exception to it. This body
      // never reads the value - it is one INPUT to the opener, and
      // `openActivityLane` already carries it in its own dependency array, so
      // a flip re-creates the opener and re-creates this callback through it.
      // Listing the raw input as well refreshes nothing the function does not
      // already refresh, which is exactly the pattern the paragraph above
      // warns about, one level down.
      //
      // Nor is the raw value what re-opens a pinned lane when the capability
      // returns: that is the effect keyed on `activityServesLocalOnly` beside
      // `openActivityLane`, which owns the wake and is untouched here.
      openActivityLane,
    ],
  );

  // The last non-null host identifies the departed slice across a disconnect.
  // A new stream client for that same host replaces its rows on the first
  // snapshot, so the rows stay visible during the reconnect.
  const reconcileServingHostMove = useCallback(
    (
      priorStreamClient: IHostStreamClient<HostStreamRpcRegistry> | null,
    ): void => {
      const priorServingHostId = previousServingHostIdRef.current;
      if (servingHostId !== null) {
        previousServingHostIdRef.current = servingHostId;
      }
      if (priorServingHostId !== null && priorServingHostId !== servingHostId) {
        tearDown();
        resetHostReplica(priorServingHostId);
      } else if (
        priorStreamClient !== null &&
        priorStreamClient !== servingStreamClient
      ) {
        tearDown();
        markHostReplicaDisconnected();
        retainCloudRelayRows();
      }
    },
    [
      servingHostId,
      servingStreamClient,
      tearDown,
      resetHostReplica,
      markHostReplicaDisconnected,
      retainCloudRelayRows,
    ],
  );

  const canKeepRoomOnCloudAdmission = useCallback((): boolean => {
    const room = roomRef.current;
    if (
      previousFeedModeRef.current !== "local" ||
      notificationFeedMode !== "cloud" ||
      !opensLegacyNotificationsRoom ||
      !authorizesCloudCapability(status) ||
      userId === null ||
      room?.accountId !== userId ||
      servingStreamClient === null ||
      openedStreamClientRef.current !== servingStreamClient ||
      cloudFeedStreamClient === null
    )
      return false;
    // A cold baseline can still be in flight. Existing rows, however, must
    // have been synchronized by this attachment before they can carry over.
    const state = useNotificationsStore.getState();
    return (
      state.connectionStatus !== "closed" &&
      state.connectionStatus !== "reconnecting" &&
      (state.entries.length === 0 || state.snapshotMeta !== room.snapshotAtOpen)
    );
  }, [
    notificationFeedMode,
    opensLegacyNotificationsRoom,
    status,
    userId,
    servingStreamClient,
    cloudFeedStreamClient,
  ]);

  // Auth identity transitions own the replica-reset responsibility: sign-out
  // and user-switch both require wiping the prior-user Y.Doc before the next
  // `openForCurrentUser()` lands a fresh snapshot over empty state.
  const onAuthTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      if (
        transition.kind === "signedOut" ||
        transition.kind === "userSwitched"
      ) {
        tearDown();
        resetIdentityReplica();
      }
    },
    [tearDown, resetIdentityReplica],
  );
  // Canonical `contextMetadata.userId`, not `profile.email` - two distinct
  // accounts can share an email, and an email-keyed comparison would then
  // misclassify a genuine user switch as an idle re-render, leaving the
  // outgoing user's collaboration/host rows visible to the incoming one.
  useAuthIdentityTransition(status, userId, onAuthTransition);

  // Open / reopen the stream on signed-in + serving-host-client transitions.
  // `servingStreamClient` flips to `null` when there is no serving host at
  // all (a relay-only shell before a host is bound) or the serving host's
  // channel drops - we teardown so the next reconnect lands on a fresh
  // client. It becomes a NEW object when the serving host respawns at a fresh
  // endpoint under the SAME `hostId` (`useHostStreamClientBindingFor` rebuilds the
  // transport on an endpoint move) - that reference change, not a `hostId`
  // comparison, is what drives teardown/reopen here, so a respawn is followed
  // even though the host identity never changed. On a shell WITH a local
  // host, switching the app-wide active host leaves `servingStreamClient`
  // untouched, so this effect intentionally does not re-run for that
  // transition; on a relay-only shell the bound host IS the serving host, so
  // there it re-runs and rebinds. A disconnect preserves host rows and
  // cursors - only the summary degrades to unknown until a replacement
  // snapshot lands; a genuine serving-host identity change is what resets the
  // host replica.
  useEffect(() => {
    const isSignedIn = authorizesCloudCapability(status);
    const priorStreamClient = previousStreamClientRef.current;
    previousStreamClientRef.current = servingStreamClient;

    settleCloudVerdictEdge(isSignedIn);
    // The two predicates answer different questions and BOTH are needed here.
    // Reconciling the cloud lanes above is about a lost CAPABILITY; stopping
    // here is about lost ADMISSION. Collapsing them into the single
    // `authorizesCloudCapability` test this used to run is what shut the local
    // lane on an unverified session - but dropping the stop altogether is the
    // opposite mistake, and would open this machine's notification lane for
    // `signed-out` and `signing-in` too, which hold no
    // plane at all. `signedOut` has already torn them down via
    // `onAuthTransition`; this keeps them from being reopened underneath it.
    if (!admitsLocalPlane(status)) {
      // `signing-in` can retain the prior identity while a replacement
      // account is being verified. Its local lanes must not keep streaming
      // under that held identity, but the replica itself stays intact until
      // the identity-transition owner decides whether a reset is warranted.
      tearDown();
      return;
    }
    // Keyed on the HOST, not the client: `useHostStreamClientBindingFor` returns a
    // client exactly when it is given an entry, so in production these two are
    // the same condition - but the test stream-factory override supplies a
    // stream with no client at all, and gating on the client would make that
    // path unreachable. Client identity still matters below, for the respawn
    // case where both sides are non-null.
    if (servingHostId === null && !cloudOnly) {
      tearDown();
      retainCloudRelayRows();
      markHostReplicaDisconnected();
      return;
    }
    reconcileServingHostMove(priorStreamClient);
    // The shell holds the published mode during a reconnect. Only a change
    // to that mode invalidates the rows and cursors for this projection.
    if (previousFeedModeRef.current !== notificationFeedMode) {
      // A CHANGE of projection, not the first read of one. The ref starts
      // `null` so the initial pass always lands here, but there is no prior
      // question for those rows to have been answered under - and a replica
      // retained across a remount (an offline client whose capability is still
      // pending) is exactly what must survive.
      const projectionChanged = previousFeedModeRef.current !== null;
      const keepRoom = canKeepRoomOnCloudAdmission();
      previousFeedModeRef.current = notificationFeedMode;
      if (keepRoom) closeFeedAndActivityStreams();
      else tearDown();
      // The cloud relay is session-owned and must restart across a capability
      // change. The local feed is re-subscribed in both modes, so the STREAM
      // survives the transition - but its accumulated rows and cursors do not.
      //
      // What changes across this boundary is what those rows MEAN. Local mode
      // asks the host for its whole origin; mixed mode asks for the exact
      // `home: local` partition. The retained replica was filled under the old
      // question and is read under the new one, so a local->mixed flip
      // reinterprets whole-origin rows as the local partition and the arriving
      // cloud snapshot double-counts every cloud-homed replica among them
      // until a fresh partition snapshot lands - indefinitely, if that stream
      // is slow or offline. Dropping the replica makes the window a brief
      // empty rather than a confidently wrong merge.
      if (projectionChanged) resetHostProjection();
      // A cloud-to-local capability change must never leave cloud rows on
      // screen. Renderer-local failure rows survive either direction because
      // no host or cloud feed can reproduce them.
      resetCloudRelaySession();
      if (!keepRoom && notificationFeedMode !== "local") {
        useNotificationsStore.getState().reset();
      }
      // The retained room owns the same lease. Explicitly reopen the other
      // lanes here since the general "any stream open" gate would skip them.
      openForCurrentUser(notificationFeedMode, isSignedIn);
      return;
    }
    // A replaced stream client under the SAME host + user (the app-wide
    // liveness rebuild after the client was closed underneath the provider)
    // closes the old client's sessions, so both notification streams must
    // rebind to the new client. The identity did not change, so every replica
    // is kept until the re-landed snapshots replace it.
    // Evaluated twice on purpose, not hoisted: the second read must see the
    // effect of the `tearDown()` immediately below it.
    const openStreams = [
      roomRef,
      activityDisposerRef,
      hostDisposerRef,
      cloudDisposerRef,
    ];
    // The cloud lane's own client counts too: in a build with a server pool
    // it is the pool's, which rebuilds independently of the serving host's.
    if (
      anyStreamOpen(openStreams) &&
      (openedStreamClientRef.current !== servingStreamClient ||
        (cloudDisposerRef.current !== null &&
          openedCloudFeedClientRef.current !== cloudFeedStreamClient))
    ) {
      tearDown();
      retainCloudRelayRows();
    }
    if (!anyStreamOpen(openStreams)) {
      openForCurrentUser(notificationFeedMode, isSignedIn);
      return;
    }
    // The activity-plane admission settles on the stream client's FIRST
    // handshake, later than every other input to this effect. A session that
    // starts unverified has its host lane open by then, so the gate above is
    // false and the session opener is never reached again - the local
    // activity lane would stay shut for the life of that session, on exactly
    // the cohort the selector exists for.
    //
    // The lane's own opener is idempotent and admission-checked, so this is a
    // no-op on every pass but the one where the admission arrives, and on a
    // verdict holder (whose lane is already open) it does nothing at all.
    openActivityLane(isSignedIn);
    openLegacyNotificationsRoom(notificationFeedMode, isSignedIn);
  }, [
    servingHostId,
    status,
    userId,
    servingStreamClient,
    cloudFeedStreamClient,
    cloudOnly,
    tearDown,
    settleCloudVerdictEdge,
    reconcileServingHostMove,
    canKeepRoomOnCloudAdmission,
    closeFeedAndActivityStreams,
    resetHostProjection,
    retainCloudRelayRows,
    resetCloudRelaySession,
    markHostReplicaDisconnected,
    openForCurrentUser,
    notificationFeedMode,
    // The second omission of the same shape, and the sharper one: this effect
    // calls the lane opener precisely BECAUSE the activity admission settles
    // later than every other input here (see the note above the call). Leaving
    // it out of the deps meant the pass that was supposed to notice the
    // admission arriving could run a closure captured before it did - the
    // effect existing for a late signal while holding an early reading of it.
    openActivityLane,
    openLegacyNotificationsRoom,
  ]);

  useEffect(() => {
    return () => {
      tearDown();
      // `tearDown` only closes streams. The view-consumption driver keeps its
      // own re-arming retry timer, and unmount is the one teardown edge that
      // reaches none of the `resetCloudRelaySession` call sites - so without
      // this, a failing server's retry chain outlives the provider.
      resetCloudEntityReadDriver();
    };
  }, [tearDown]);

  return (
    <NotificationConsumptionContext.Provider value={consumeFocusedEntity}>
      {/* Every other reachable host's copy delta while the cloud lane does
          not serve, under the account it opens as. */}
      {notificationFeedMode === "cloud" &&
      admitsLocalPlane(status) &&
      userId !== null ? (
        <OtherOriginCopyDeltaStreams
          key={userId}
          servingHostId={servingHostId}
        />
      ) : null}
      {props.children}
    </NotificationConsumptionContext.Provider>
  );
}

/**
 * True when this provider still holds any of its streams open.
 *
 * Extracted because the reopen effect tests the same set twice - once as "any
 * open" and once as "none open" - and the activity disposer (host-selected
 * activity planes) made each of those a four-term boolean, pushing the effect
 * past the complexity ceiling. Structurally typed over `{ current }` so it
 * takes ref objects without this module depending on React's ref types.
 */
function anyStreamOpen(
  refs: readonly { readonly current: (() => void) | RoomSubscription | null }[],
): boolean {
  return refs.some((ref) => ref.current !== null);
}

function scopeFromFocusedPresence(
  focused: FocusedHostNotificationPresence | null,
): FocusedNotificationScope | null {
  if (focused === null || focused.entity.epicId === undefined) return null;
  return {
    originHostId: focused.originHostId,
    entity:
      focused.entity.chatId === undefined
        ? { epicId: focused.entity.epicId }
        : {
            epicId: focused.entity.epicId,
            chatId: focused.entity.chatId,
          },
  };
}

function focusedNotificationScopesMatch(
  left: FocusedNotificationScope,
  right: FocusedNotificationScope,
): boolean {
  return (
    left.originHostId === right.originHostId &&
    notificationEntitiesMatch(left.entity, right.entity)
  );
}

function createFallbackNotificationsWindowId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi.randomUUID === "function") {
    return `browser:${cryptoApi.randomUUID()}`;
  }
  return `browser:${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

interface CloudRequestToastIdentity {
  readonly requestId: string | null;
  readonly cloudEntryId: string;
}

const EMPTY_RESOLVED_REQUEST_TARGET: ResolvedRequestToastTarget = {
  requestIds: [],
  cloudEntryIds: [],
  hostNotificationIds: [],
};

function resolvedRequestTargetFromEntries(
  entries: ReadonlyArray<HostNotificationCloudEntryV213>,
  originHostId: string | null,
): ResolvedRequestToastTarget {
  const requestIds: string[] = [];
  const hostNotificationIds: ScopedHostNotificationId[] = [];
  for (const entry of entries) {
    if (!isResolvedRequestOpenedEntry(entry)) continue;
    const requestId = requestOpenedIdOfEntry(entry);
    if (requestId !== null) {
      requestIds.push(requestId);
    }
    hostNotificationIds.push({ originHostId, id: entry.id });
  }
  return { requestIds, cloudEntryIds: [], hostNotificationIds };
}

function requestIdsFromHostById(
  ids: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const byId = useHostNotificationsStore.getState().byId;
  const requestIds: string[] = [];
  for (const id of ids) {
    if (!Object.hasOwn(byId, id)) continue;
    const requestId = requestOpenedIdOfEntry(byId[id]);
    if (requestId !== null) {
      requestIds.push(requestId);
    }
  }
  return requestIds;
}

function cloudRowRequestToastIdentity(
  row: HostNotificationsCloudFeedRowV113,
): CloudRequestToastIdentity | null {
  if (row.entry.kind !== "request.opened") return null;
  // Track the unique occurrence id (`row.entryId`), never `row.coalesceKey`
  // so removing a replaced row cannot suppress its successor sharing the same
  // grouping key.
  return {
    requestId: requestOpenedIdOfEntry(row.entry),
    cloudEntryId: row.entryId,
  };
}

function appendCloudIdentity(
  identity: CloudRequestToastIdentity,
  requestIds: string[],
  cloudEntryIds: string[],
): void {
  if (identity.requestId !== null) {
    requestIds.push(identity.requestId);
  }
  cloudEntryIds.push(identity.cloudEntryId);
}

function appendResolvedHostDeltaEntries(
  entries: ReadonlyArray<HostNotificationCloudEntryV213>,
  originHostId: string | null,
  unresolvedDeltaRequestIds: Set<string>,
  target: {
    readonly requestIds: string[];
    readonly hostNotificationIds: ScopedHostNotificationId[];
  },
): void {
  for (const entry of entries) {
    if (entry.kind !== "request.opened") continue;
    const requestId = requestOpenedIdOfEntry(entry);
    if (entry.resolvedAt === null) {
      if (requestId !== null) {
        unresolvedDeltaRequestIds.add(requestId);
      }
      continue;
    }
    if (requestId !== null) {
      target.requestIds.push(requestId);
    }
    target.hostNotificationIds.push({ originHostId, id: entry.id });
  }
}

function appendResolvedCloudCopyEntries(
  cloudRows: CloudNotificationsState["rows"],
  appliedJoin: NonNullable<NotificationHostPlane["appliedJoin"]>,
  unresolvedDeltaRequestIds: ReadonlySet<string>,
  target: { readonly requestIds: string[]; readonly cloudEntryIds: string[] },
): void {
  for (const [entryId, patch] of appliedJoin.patches) {
    if (patch.resolvedAt === null) continue;
    const row = cloudRows[cloudNotificationFeedId(entryId)];
    const identity =
      row === undefined ? null : cloudRowRequestToastIdentity(row);
    if (identity !== null) {
      appendCloudIdentity(identity, target.requestIds, target.cloudEntryIds);
    }
  }
  for (const entryId of appliedJoin.hiddenIds) {
    const row = cloudRows[cloudNotificationFeedId(entryId)];
    const identity =
      row === undefined ? null : cloudRowRequestToastIdentity(row);
    if (identity === null) continue;
    if (
      identity.requestId !== null &&
      unresolvedDeltaRequestIds.has(identity.requestId)
    ) {
      continue;
    }
    appendCloudIdentity(identity, target.requestIds, target.cloudEntryIds);
  }
}

function resolvedRequestTargetFromAcceptedPlane(
  cloudRows: CloudNotificationsState["rows"],
  plane: NotificationHostPlane,
  servingHostId: string | null,
): ResolvedRequestToastTarget {
  const requestIds: string[] = [];
  const cloudEntryIds: string[] = [];
  const hostNotificationIds: ScopedHostNotificationId[] = [];
  const unresolvedDeltaRequestIds = new Set<string>();
  if (plane.reading === "delta") {
    appendResolvedHostDeltaEntries(
      Object.values(plane.hostById),
      servingHostId,
      unresolvedDeltaRequestIds,
      { requestIds, hostNotificationIds },
    );
  }
  for (const origin of plane.otherOrigins) {
    if (origin.reading !== "delta") continue;
    appendResolvedHostDeltaEntries(
      Object.values(origin.byId),
      origin.hostId,
      unresolvedDeltaRequestIds,
      { requestIds, hostNotificationIds },
    );
  }
  if (plane.appliedJoin !== null) {
    appendResolvedCloudCopyEntries(
      cloudRows,
      plane.appliedJoin,
      unresolvedDeltaRequestIds,
      { requestIds, cloudEntryIds },
    );
  }
  return { requestIds, cloudEntryIds, hostNotificationIds };
}

function scopeHostNotificationIds(
  originHostId: string | null,
  ids: ReadonlyArray<string>,
): ScopedHostNotificationId[] {
  return ids.map((id) => ({ originHostId, id }));
}

function resolvedRequestTargetFromHostFeedFrame(
  frame: HostNotificationsFeedFrame,
  originHostId: string | null,
): ResolvedRequestToastTarget {
  switch (frame.kind) {
    case "snapshot":
    case "partitionSnapshot":
      return resolvedRequestTargetFromEntries(
        [...frame.attention.entries, ...frame.recent.entries],
        originHostId,
      );
    case "copyDelta":
      // Accepted copy deltas (serving host and other origins) are reconciled
      // through `getNotificationHostPlane()` so version checks are honored.
      return EMPTY_RESOLVED_REQUEST_TARGET;
    case "readStateChanged":
      return {
        requestIds:
          frame.resolvedAt === null ? [] : requestIdsFromHostById(frame.ids),
        cloudEntryIds: [],
        hostNotificationIds: scopeHostNotificationIds(originHostId, [
          ...(frame.resolvedAt === null ? [] : frame.ids),
          ...frame.removedIds,
        ]),
      };
    case "removed":
    case "cleared":
      return {
        requestIds: [],
        cloudEntryIds: [],
        hostNotificationIds: scopeHostNotificationIds(
          originHostId,
          frame.removedIds,
        ),
      };
    case "upserted": {
      const resolved = isResolvedRequestOpenedEntry(frame.entry);
      const requestId = resolved ? requestOpenedIdOfEntry(frame.entry) : null;
      return {
        requestIds: requestId === null ? [] : [requestId],
        cloudEntryIds: [],
        hostNotificationIds: scopeHostNotificationIds(
          originHostId,
          resolved ? [frame.entry.id, ...frame.removedIds] : frame.removedIds,
        ),
      };
    }
  }
}

function reconcileCloudResolvedRequests(
  rows: ReadonlyArray<HostNotificationsCloudFeedRowV113>,
  previousUnresolved: ReadonlyMap<string, CloudRequestToastIdentity>,
): {
  readonly resolvedTarget: ResolvedRequestToastTarget;
  readonly nextUnresolved: ReadonlyMap<string, CloudRequestToastIdentity>;
} {
  const nextUnresolved = new Map<string, CloudRequestToastIdentity>();
  const unresolvedRequestIds = new Set<string>();
  const requestIds: string[] = [];
  const cloudEntryIds: string[] = [];
  for (const row of rows) {
    if (row.entry.kind !== "request.opened") continue;
    const identity = cloudRowRequestToastIdentity(row);
    if (identity === null) continue;
    if (row.entry.resolvedAt === null) {
      nextUnresolved.set(row.entryId, identity);
      if (identity.requestId !== null) {
        unresolvedRequestIds.add(identity.requestId);
      }
    } else {
      appendCloudIdentity(identity, requestIds, cloudEntryIds);
    }
  }
  for (const [entryId, identity] of previousUnresolved) {
    if (!nextUnresolved.has(entryId)) {
      cloudEntryIds.push(identity.cloudEntryId);
      if (
        identity.requestId !== null &&
        !unresolvedRequestIds.has(identity.requestId)
      ) {
        requestIds.push(identity.requestId);
      }
    }
  }
  return {
    resolvedTarget: { requestIds, cloudEntryIds, hostNotificationIds: [] },
    nextUnresolved,
  };
}
