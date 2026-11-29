import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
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
  selectCloudLaneServing,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";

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
 * does: it is not asked again until its client learns its methods again
 * (`noteNotServed`). A stream closes,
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
  const { entries } = useHostDirectoryReading();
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
 * the shown copy's version. Only mounted while that holds.
 */
const OTHER_ORIGIN_CLOUD_LANE: HostNotificationsCloudLane = {
  serving: () => false,
  copyVersion: () => useCloudNotificationsStore.getState().copyVersion,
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
    useStreamMethodSchemaVersionFor(client, FEED_SUBSCRIBE),
  );
  const notServed = useSyncExternalStore(
    subscribeNotServed,
    () => client !== null && notServedBy.has(client),
    () => false,
  );
  const authService = useAuthService();
  useEffect(() => {
    if (client === null || !mayOfferCopyDelta || notServed) return undefined;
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
          onNotServed: () => noteNotServed(client),
        },
      },
    );
    return () => {
      dispose();
      connection.release();
    };
  }, [client, mayOfferCopyDelta, notServed, hostId, authService]);
  return null;
}

const FEED_SUBSCRIBE = "host.notifications.feed.subscribe";

type NotServedSource = Pick<
  IHostStreamClient<HostStreamRpcRegistry>,
  "getMethodSchemaVersion" | "subscribeMethodSupport"
>;

/**
 * The stream clients whose host closed the copy-delta stream with
 * `STREAM_METHOD_NOT_FOUND`. A team computer answers that way: it does not
 * serve this person's notification streams. Each value releases the watch
 * that ends the record. Keyed by the client, so the record outlives an
 * outage, and a changed identity starts without one, because it binds a new
 * client. Such a host's origin keeps its released behaviour.
 */
const notServedBy = new WeakMap<NotServedSource, () => void>();
const notServedListeners = new Set<() => void>();

function subscribeNotServed(listener: () => void): () => void {
  notServedListeners.add(listener);
  return () => {
    notServedListeners.delete(listener);
  };
}

function notifyNotServed(): void {
  for (const listener of Array.from(notServedListeners)) listener();
}

/**
 * Records that `client`'s host does not serve the copy-delta stream. The
 * record ends when the client learns the host's methods again: its
 * negotiated `feed.subscribe` version is withdrawn and then learned back, as
 * a reconnect does, since it may reach a new incarnation of the host; or it
 * is learned at another version. A notification that leaves the version as
 * it was keeps the record. The refused session's own removal sends one, and
 * ending the record there would reopen the stream with no backoff at all.
 */
function noteNotServed(client: NotServedSource): void {
  if (notServedBy.has(client)) return;
  const refusedAt = client.getMethodSchemaVersion(FEED_SUBSCRIBE);
  let withdrawn = refusedAt === null;
  const release = client.subscribeMethodSupport(() => {
    const version = client.getMethodSchemaVersion(FEED_SUBSCRIBE);
    if (version === null) {
      withdrawn = true;
      return;
    }
    if (
      !withdrawn &&
      refusedAt !== null &&
      version.major === refusedAt.major &&
      version.minor === refusedAt.minor
    ) {
      return;
    }
    notServedBy.get(client)?.();
    notServedBy.delete(client);
    notifyNotServed();
  });
  notServedBy.set(client, release);
  notifyNotServed();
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
