import type { RegisterLoginRemoval } from "@traycer-clients/shared/host-transport/browser-sessions-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostGrantKey } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  FollowingStreamClient,
  type ConnectionStanding,
} from "@traycer-clients/shared/host-transport/following-stream-client";
import type { HostEndpointProvider } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";
import { subscribeStreamWakeReconnect } from "@/lib/host/stream-wake-reconnect";
import {
  connectionIdentity,
  remoteAwareOwnerIdentity,
} from "@/lib/host/transport-key";
import { appLogger } from "@/lib/logger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export interface DurableStreamTransport {
  readonly registerLoginRemoval?: RegisterLoginRemoval;
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  /**
   * Tears down wake + endpoint-change wiring then the socket. The owning session
   * calls it exactly once - when it disposes, or before rebuilding on `retry()`.
   */
  readonly close: () => void;
}

/** A durable session transport whose owner can attribute its final close. */
export interface AttributableDurableStreamTransport extends DurableStreamTransport {
  /** A dialable local endpoint or its reported version changed. */
  readonly subscribeHostRedial?: (listener: () => void) => () => void;
  /**
   * Close through the transport so wake, endpoint and recovery listeners
   * are removed before socket notifications can race reconnects. Use
   * close() when no specific diagnostic reason applies.
   */
  readonly closeWithReason: (reason: string) => void;
}

interface DurableEndpointSource {
  readonly endpoint: HostEndpointProvider;
  /** The bound host's row as the directory lists it now. */
  readonly row: () => HostDirectoryEntry | null;
  /** Listen to directory changes, including ones that do not affect this host. */
  readonly subscribeEndpointChange: (onChange: () => void) => () => void;
}

/**
 * What happens to an open stream when its computer comes back with other keys
 * or another address. `replaced`: its holder is built on them
 * (`remoteAwareOwnerIdentity`) and opens a new one, so nothing is sent twice.
 * `followed`: its holder would not notice, so the stream is opened again here.
 */
export type NewHostKeys = "replaced" | "followed";

interface DurableStreamTransportParams extends DurableEndpointSource {
  readonly target: HostDirectoryEntry;
  /** The signed-in user this transport is built for (S1 cache key). */
  readonly userId: string;
  readonly onNewKeys: NewHostKeys;
  readonly signedInUserId: () => string | null;
  /** Whether the directory lets a connection open on exactly this row now. */
  readonly isAdmitted: (row: HostDirectoryEntry) => boolean;
  readonly bearer: BearerSourceProvider;
  readonly auth: StreamAuthRevalidator;
  readonly runnerHost: IRunnerHost;
  /** Same-user credentialUpdate keeps open host contexts current. */
  readonly subscribeBearerRotation: (onRotation: () => void) => () => void;
  /**
   * On a retained context, demotion withdraws the verdict before rotating
   * the bearer. Promotion can reuse it, so listening only for rotations
   * could leave requests refused until redial.
   */
  readonly subscribeCloudVerdictChange: (onChange: () => void) => () => void;
  /**
   * Forward each recovery to HostClient for the host bound at open.
   * It coalesces reports from every stream connected to that host.
   */
  readonly notifyRecoveredForNamedHost: (
    kind: AvailabilityRecoveryKind,
  ) => void;
}

function buildClient(
  params: DurableStreamTransportParams,
  target: HostDirectoryEntry,
): IHostStreamClient<HostStreamRpcRegistry> | null {
  return buildHostStreamClient({
    target,
    endpoint: params.endpoint,
    bearer: params.bearer,
    cloudAuthorized: () =>
      authorizesCloudCapability(useAuthStore.getState().status),
    authnBaseUrl: params.runnerHost.authnBaseUrl,
    auth: params.auth,
    hostTokens: params.runnerHost.hostTokens,
    userId: params.userId,
    // Durable warm session: its streams re-snapshot on replay, so the
    // process-wide sweep may probe or force-drop it freely.
    proactiveWakeEligible: true,
    // Owned-lifetime transport: eager warm-connect is correct here.
    autoStart: true,
    watchHostTokens: true,
  });
}

/**
 * The client of a remote computer. Another registration, owner or access only
 * connects again underneath. For other keys or another address see
 * {@link NewHostKeys}.
 */
function followRemoteComputer(
  params: DurableStreamTransportParams,
): IHostStreamClient<HostStreamRpcRegistry> | null {
  const { target, userId } = params;
  const peer = remoteAwareOwnerIdentity(target, userId);
  let opened = target;
  const open = (row: HostDirectoryEntry) => {
    const client = params.isAdmitted(row) ? buildClient(params, row) : null;
    if (client !== null) opened = row;
    return client;
  };
  const standing = (): ConnectionStanding => {
    if (params.signedInUserId() !== userId) return "gone";
    const row = params.row();
    if (row === null) return "left";
    if (row.withheld)
      return hostGrantKey(row) === hostGrantKey(opened) ? "waiting" : "left";
    if (
      params.onNewKeys === "replaced" &&
      remoteAwareOwnerIdentity(row, userId) !== peer
    )
      return "gone";
    if (connectionIdentity(row, userId) !== connectionIdentity(opened, userId))
      return "moved";
    return params.isAdmitted(row) ? "current" : "waiting";
  };
  const first = open(target);
  // A computer that registered again is known before the list that shows it.
  if (first === null && params.isAdmitted(target)) return null;
  return new FollowingStreamClient(
    {
      open: () => {
        const row = params.row();
        return row === null ? null : open(row);
      },
      standing,
      subscribe: params.subscribeEndpointChange,
    },
    first,
  );
}

/**
 * Session stores own this transport across tile unmounts. Keep auth, wake,
 * endpoint and availability recovery together so every durable stream can
 * revalidate on UNAUTHORIZED and reconnect on resume or coming online.
 * Read the live endpoint on each dial because a host can move while no tile
 * is mounted. Watch for changes even while awake to skip the pong timeout.
 * Wiring failures dispose subscriptions before closing the socket. Callers
 * must also close the transport if building a typed client on top throws.
 */
export function openDurableStreamTransport(
  params: DurableStreamTransportParams,
): AttributableDurableStreamTransport {
  const wsStreamClient = isRemoteHostDirectoryEntry(params.target)
    ? followRemoteComputer(params)
    : buildClient(params, params.target);
  if (wsStreamClient === null) {
    // Callers gate missing targets. A supplied target can still fail before
    // dialing on minimum version or a malformed remote registry key.
    throw new Error(
      `Host ${params.target.hostId} is below the minimum host version or has an invalid public key; cannot open a durable stream`,
    );
  }
  appLogger.debug("[stream] durable transport opened", {
    hasEndpoint: params.endpoint() !== null,
  });
  const disposers: Array<() => void> = [];
  const redialListeners = new Set<() => void>();
  try {
    disposers.push(
      params.subscribeBearerRotation(() => {
        wsStreamClient.notifyBearerRotated();
      }),
    );
    disposers.push(
      params.subscribeCloudVerdictChange(() => {
        wsStreamClient.notifyCloudVerdictChanged();
      }),
    );
    disposers.push(
      subscribeStreamWakeReconnect(wsStreamClient, params.runnerHost),
    );
    disposers.push(
      subscribeEndpointRedial(wsStreamClient, params, () => {
        for (const listener of redialListeners) listener();
      }),
    );
    disposers.push(
      wsStreamClient.subscribeAvailabilityRecovered(
        params.notifyRecoveredForNamedHost,
      ),
    );
  } catch (cause) {
    appLogger.error("[stream] durable transport wiring failed", {}, cause);
    disposers.forEach((dispose) => dispose());
    wsStreamClient.close("durable-transport-wiring-failed");
    throw cause;
  }
  const closeWithReason = (reason: string): void => {
    // Dispose wake + endpoint-change wiring BEFORE the socket, so neither can
    // fire `reconnectAll` on a socket that is being torn down.
    disposers.forEach((dispose) => dispose());
    redialListeners.clear();
    wsStreamClient.close(reason);
  };
  return {
    wsStreamClient,
    registerLoginRemoval: (send) =>
      params.runnerHost.browserView?.registerDirectLoginRemoval(
        params.userId,
        params.target.hostId,
        () => params.bearer()?.identity.userId === params.userId && send(),
      ) ?? null,
    close: () => {
      closeWithReason("durable-transport-closed");
    },
    closeWithReason,
    ...(params.target.kind === "local"
      ? {
          subscribeHostRedial: (listener: () => void) => {
            redialListeners.add(listener);
            return () => {
              redialListeners.delete(listener);
            };
          },
        }
      : {}),
  };
}

/**
 * Compare URLs because directory updates can recreate unchanged entries.
 * Record null without dialing so a return to the same URL reconnects.
 * A version change at a stable address suggests a restart. Hasten backoff
 * without dropping an open socket.
 */
function subscribeEndpointRedial(
  client: IHostStreamClient<HostStreamRpcRegistry>,
  { endpoint, row, subscribeEndpointChange }: DurableEndpointSource,
  notifyRedial: () => void,
): () => void {
  let lastWebsocketUrl = endpoint()?.websocketUrl ?? null;
  let lastVersion = row()?.version ?? null;
  return subscribeEndpointChange(() => {
    // The directory cannot say where the computer is, so it has not moved.
    if (row()?.withheld === true) return;
    const nextWebsocketUrl = endpoint()?.websocketUrl ?? null;
    const nextVersion = row()?.version ?? null;
    const versionChanged = nextVersion !== lastVersion;
    lastVersion = nextVersion;
    if (nextWebsocketUrl === lastWebsocketUrl) {
      if (versionChanged) {
        client.noteHostMayHaveRestarted?.("host-version-change");
        if (nextWebsocketUrl !== null && nextVersion !== null) notifyRedial();
      }
      return;
    }
    lastWebsocketUrl = nextWebsocketUrl;
    if (nextWebsocketUrl !== null) {
      appLogger.debug("[stream] durable endpoint changed - reconnecting", {});
      // The host moved to a new address: the current socket points somewhere
      // that no longer serves this host, so it must be dropped whether or not
      // it still answers. Not a wake - no probe.
      client.reconnectAll("host-endpoint-change", {
        probeFirst: false,
        wakeProbe: null,
      });
      notifyRedial();
    }
  });
}
