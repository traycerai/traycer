import {
  useEffect,
  useLayoutEffect,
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
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useAuthService, useHostClient } from "@/lib/host";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { signInRecoveryForStream } from "@/lib/host/stream-presents-sign-in";
import { useStreamMethodSchemaVersionFor } from "@/lib/host/stream-runtime-context";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import {
  holdsOtherOriginDial,
  releaseOtherOriginDial,
  subscribeOtherOriginDialAdmission,
  tryAcquireOtherOriginDial,
} from "@/providers/other-origin-feed-admission";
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
 * While this client's cloud lane does not serve, one `feed.subscribe@1.9`
 * stream to every reachable host other than the notification host, carrying
 * that host's copy delta for its own origin (`HostOriginSlice`). Each such
 * host re-sends its delta whole on every change, so the bell, the list, the
 * icon and every host's dots move with it, through the one merge in
 * `host-copy-delta.ts`.
 *
 * A stream opens only to a host the directory answers for, that is
 * reachable and whose lease is not dead. It subscribes pinned to `@1.9`, which
 * dials a transport no other surface has started: a host below it refuses
 * before anything is sent, and keeps its released behaviour. So does a host
 * that closes the stream with `STREAM_METHOD_NOT_FOUND`, as a team computer
 * does. It is not asked again, in this outage or a later one, until a
 * handshake learns it at another version, or its identity changes
 * (`origin-stream-not-served.ts`).
 * A stream closes,
 * and its slice goes, when the lane serves again, the copy is withdrawn, or
 * the host stops qualifying. An origin without a stream reads the copy, with
 * "status unavailable" wherever that host's answer was; one that served a
 * delta during this outage reads it on its dots too (`deltaOriginIds`), until
 * the outage ends here.
 *
 * Mounted in cloud mode only, and keyed by the account by its caller: a
 * stream belongs to the account it opened as.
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
  // The outage ends with the lane serving or the copy gone, and with this
  // mount (cloud mode left, or another account).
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
  const entry = useHostDirectoryEntryForHostId(hostId);
  const streamAuth = useStreamAuthRevalidator();
  const binding = useHostStreamClientBindingFor(
    reachable && !dead ? entry : null,
    streamAuth,
  );
  const hostClient = useHostClient();
  const requestContextUserId = useRequestContextUserId(hostClient);
  // The binding is this host's only while its owner identity is the one this
  // entry demands: a replacement arrives a commit after the entry moves
  // (the notification host's stream reads it the same way).
  const ownerIdentity = remoteAwareOwnerIdentityKey(
    reachable && !dead ? entry : null,
    requestContextUserId,
  );
  const client =
    binding !== null &&
    ownerIdentity !== null &&
    binding.transportKey === ownerIdentity
      ? binding.client
      : null;
  // Unknown until a transport to the host has started: the pinned
  // subscribe below starts it, and refuses a host below `@1.9`.
  const mayOfferCopyDelta = mayServeCopyDelta(
    useStreamMethodSchemaVersionFor(
      client,
      "host.notifications.feed.subscribe",
    ),
  );
  const notServed = useSyncExternalStore(
    subscribeOriginStreamNotServed,
    () =>
      client !== null &&
      ownerIdentity !== null &&
      isOriginStreamNotServed(ownerIdentity),
    () => false,
  );
  const sessionReady = useSyncExternalStore(
    subscribeRemoteSessionReadiness,
    () => hasReadyRemoteSession(hostId),
    () => false,
  );
  const wantsFeed =
    client !== null &&
    ownerIdentity !== null &&
    mayOfferCopyDelta &&
    !notServed;
  const dialPermitted = useOtherOriginDialPermit(
    hostId,
    wantsFeed,
    sessionReady,
  );
  const authService = useAuthService();
  useEffect(() => {
    if (
      !dialPermitted ||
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
    dialPermitted,
    client,
    ownerIdentity,
    mayOfferCopyDelta,
    notServed,
    hostId,
    authService,
  ]);
  return null;
}

/**
 * Ready sessions are permitted at once and do not take a dial slot.
 * A feed that still has to dial takes one of the feed slots, or waits
 * in the order it started waiting.
 *
 * The slot set is the permit. Reading it through the store, and taking
 * it in a layout effect, means a grant is visible to the stream effect
 * of the same commit: a session that was ready and then is not keeps its
 * stream when a slot is free, and drops it when the slots are full.
 * Releasing here, including when the feed no longer wants a dial, drops
 * the slot and any queue entry.
 */
function useOtherOriginDialPermit(
  hostId: string,
  wantsFeed: boolean,
  sessionReady: boolean,
): boolean {
  const holding = useSyncExternalStore(
    subscribeOtherOriginDialAdmission,
    () => holdsOtherOriginDial(hostId),
    () => false,
  );
  useLayoutEffect(() => {
    if (!wantsFeed || sessionReady) {
      releaseOtherOriginDial(hostId);
      return undefined;
    }
    const take = (): void => {
      tryAcquireOtherOriginDial(hostId);
    };
    take();
    const unsubscribe = subscribeOtherOriginDialAdmission(take);
    return () => {
      unsubscribe();
      releaseOtherOriginDial(hostId);
    };
  }, [hostId, wantsFeed, sessionReady]);
  return wantsFeed && (sessionReady || holding);
}

/** `feed.subscribe` is not known to fall below `@1.9`, the minor that
 * carries the copy delta: below it the host keeps its released behaviour for
 * this client, and is not subscribed again. */
function mayServeCopyDelta(version: SchemaVersion | null): boolean {
  return (
    version === null ||
    (version.major === 1 &&
      version.minor >= HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR)
  );
}
