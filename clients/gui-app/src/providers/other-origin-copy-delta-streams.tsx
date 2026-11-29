import { useEffect, type ReactNode } from "react";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
 * reachable, whose lease is not dead and that offers `@1.9`; it closes, and
 * its slice goes, when the lane serves again, the copy is withdrawn, or the
 * host stops qualifying. An origin without a stream reads the copy, as
 * released, with "status unavailable" wherever that host's answer was.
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
  if (laneServing || !copyShown || entries === undefined) return null;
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
  const offersCopyDelta = servesCopyDelta(
    useStreamMethodSchemaVersionFor(
      client,
      "host.notifications.feed.subscribe",
    ),
  );
  const authService = useAuthService();
  useEffect(() => {
    if (client === null || !offersCopyDelta) return undefined;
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
        origin: hostId,
      },
    );
    return () => {
      dispose();
      connection.release();
    };
  }, [client, offersCopyDelta, hostId, authService]);
  return null;
}

/** The negotiated `feed.subscribe` carries the copy delta (`@1.9`). Below
 * it the host keeps its released behaviour for this client. */
function servesCopyDelta(version: SchemaVersion | null): boolean {
  return (
    version !== null &&
    version.major === 1 &&
    version.minor >= HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR
  );
}
