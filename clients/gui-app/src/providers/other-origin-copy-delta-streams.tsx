import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { canServePersonalNotifications } from "@/lib/notifications/notification-computer";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  clearDialInitiator,
  noteDialInitiator,
} from "@traycer-clients/shared/host-transport/remote/dial-initiator";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR } from "@traycer/protocol/host/notifications/contracts";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useHostStreamClientBindingWithDemand } from "@/hooks/host/use-host-stream-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useAuthService, useHostClient } from "@/lib/host";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { signInRecoveryForStream } from "@/lib/host/stream-presents-sign-in";
import {
  useStreamMethodSchemaVersionFor,
  useStreamMethodSupportFor,
} from "@/lib/host/stream-runtime-context";
import {
  hostTransportKeyFor,
  remoteAwareOwnerIdentityKey,
} from "@/lib/host/transport-key";
import { OtherOriginDial } from "@/providers/other-origin-feed-admission";
import {
  selectCloudLaneServing,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";
import {
  isOriginStreamNotServed,
  noteOriginStreamNotServed,
  subscribeOriginStreamNotServed,
} from "@/stores/notifications/origin-stream-not-served";

/**
 * During a cloud outage with a visible copy, subscribe to other eligible
 * origins, excluding the notification host and pool. Require a reachable
 * directory host that serves personal notifications, a matching owner
 * and no dead lease. Merge full origin deltas across indicators.
 *
 * Require host.notifications.feed.subscribe major 1, minor 9 or later.
 * Skip known incompatible versions. Remember unsupported versions and
 * STREAM_METHOD_NOT_FOUND across outages for this owner identity until
 * the negotiated feed version changes.
 *
 * The caller keys these streams by account in cloud mode. Drop the stream
 * and slice when eligibility or the outage ends. Missing live status reads
 * as unavailable. Remember origins for their dots until the outage ends.
 */
export function OtherOriginCopyDeltaStreams(props: {
  readonly servingHostId: string | null;
}): ReactNode {
  const laneServing = useCloudNotificationsStore(selectCloudLaneServing);
  const copyShown = useCloudNotificationsStore(
    (state) => state.copyVersion !== null,
  );
  const { entries } = useHostDirectoryReading(true);
  const outage = !laneServing && copyShown;
  // Leaving cloud mode or switching accounts also ends this mount's outage.
  useEffect(() => {
    if (!outage) useHostNotificationsStore.getState().forgetDeltaOrigins();
  }, [outage]);
  useEffect(
    () => () => useHostNotificationsStore.getState().forgetDeltaOrigins(),
    [],
  );
  if (!outage || entries === undefined) return null;
  return entries
    .filter(
      (entry) =>
        entry.hostId !== props.servingHostId && entry.hostId !== POOL_HOST_ID,
    )
    .map((entry) => (
      <OtherOriginCopyDeltaStream key={entry.hostId} hostId={entry.hostId} />
    ));
}

/**
 * The cloud lane as another origin's stream reports it: never serving, with
 * the shown copy's version while the outage holds. The version is withdrawn
 * (`null`) the moment the lane serves, as when the copy goes: a live snapshot
 * moves the version and serves the lane in one update, and the stream ends
 * on it before this component unmounts it.
 */
const OTHER_ORIGIN_CLOUD_LANE: HostNotificationsCloudLane = {
  serving: () => false,
  copyVersion: () => {
    const state = useCloudNotificationsStore.getState();
    return selectCloudLaneServing(state) ? null : state.copyVersion;
  },
  subscribe: (listener) => useCloudNotificationsStore.subscribe(listener),
};

function OtherOriginCopyDeltaStream(props: {
  readonly hostId: string;
}): ReactNode {
  const { hostId } = props;
  const reachable = useHostReachability(hostId).status === "reachable";
  const dead = useHostLease(hostId)?.status === "dead";
  const streamAuth = useStreamAuthRevalidator();
  const hostClient = useHostClient();
  const requestContextUserId = useRequestContextUserId(hostClient);
  const entry = useHeldHostEntry(
    useHostDirectoryEntryForHostId(hostId),
    requestContextUserId,
  );
  // The binding is this host's only while its owner identity is the one this
  // entry demands: a replacement arrives a commit after the entry moves
  // (the notification host's stream reads it the same way).
  const ownerIdentity = remoteAwareOwnerIdentityKey(
    reachable && !dead && canServePersonalNotifications(entry) ? entry : null,
    requestContextUserId,
  );
  const notServed = useSyncExternalStore(
    subscribeOriginStreamNotServed,
    () => ownerIdentity !== null && isOriginStreamNotServed(ownerIdentity),
    () => false,
  );
  const demand = useMemo(
    () =>
      new OtherOriginDial(
        hostId,
        () =>
          ownerIdentity !== null &&
          !isOriginStreamNotServed(ownerIdentity) &&
          OTHER_ORIGIN_CLOUD_LANE.copyVersion() !== null,
      ),
    [hostId, ownerIdentity],
  );
  // Host-level readiness is only a hint to try a warm binding. A miss
  // still goes through the session's permit check before a grant.
  const ready = useSyncExternalStore(
    subscribeRemoteSessionReadiness,
    () => entry?.kind !== "remote" || hasReadyRemoteSession(hostId),
    () => false,
  );
  const eligible =
    ownerIdentity !== null &&
    !notServed &&
    hostTransportKeyFor(entry, ready) !== null;
  const activated = useSyncExternalStore(
    demand.subscribe,
    demand.isActivated,
    () => false,
  );
  useLayoutEffect(
    () => (eligible ? demand.mount() : undefined),
    [demand, eligible],
  );
  useLayoutEffect(() => {
    if (eligible) demand.start(ready);
  }, [demand, eligible, ready]);
  const binding = useHostStreamClientBindingWithDemand(
    eligible && activated ? entry : null,
    streamAuth,
    demand,
  );
  const client =
    binding !== null &&
    ownerIdentity !== null &&
    binding.transportKey === ownerIdentity
      ? binding.client
      : null;
  // A pinned subscription can start a cold transport to learn support.
  const support = useStreamMethodSupportFor(
    client,
    "host.notifications.feed.subscribe",
  );
  const version = useStreamMethodSchemaVersionFor(
    client,
    "host.notifications.feed.subscribe",
  );
  const mayOfferCopyDelta =
    support !== "unsupported" && mayServeCopyDelta(version);
  useLayoutEffect(() => {
    if (client === null || ownerIdentity === null) return;
    if (!mayOfferCopyDelta) noteOriginStreamNotServed(ownerIdentity, hostId);
  }, [client, hostId, ownerIdentity, mayOfferCopyDelta]);
  const authService = useAuthService();
  useEffect(() => {
    if (
      client === null ||
      ownerIdentity === null ||
      !mayOfferCopyDelta ||
      notServed
    ) {
      return undefined;
    }
    noteDialInitiator(hostId, "other-origin-copy-delta");
    const connection = acquireHostConnection(hostId);
    const dispose = openHostNotificationsStream(
      connection.reconnect,
      client,
      signInRecoveryForStream(hostId, () => {
        void authService.revalidateCurrentContext();
      }),
      {
        // Presence stays with the notification host's stream.
        windowId: "",
        now: () => Date.now(),
        displayChannelEmission: () => undefined,
        onFeedFrame: () => undefined,
        onPresenceChanged: () => undefined,
        onStreamOpened: () => undefined,
        cloudLane: OTHER_ORIGIN_CLOUD_LANE,
        role: {
          kind: "otherOrigin",
          hostId,
          onNotServed: () => noteOriginStreamNotServed(ownerIdentity, hostId),
        },
      },
    );
    return () => {
      dispose();
      connection.release();
      clearDialInitiator(hostId, "other-origin-copy-delta");
    };
  }, [
    client,
    ownerIdentity,
    mayOfferCopyDelta,
    notServed,
    hostId,
    authService,
  ]);
  return null;
}

/** Allow unknown versions until the pinned subscription negotiates. */
function mayServeCopyDelta(version: SchemaVersion | null): boolean {
  return (
    version === null ||
    (version.major === 1 &&
      version.minor >= HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR)
  );
}
