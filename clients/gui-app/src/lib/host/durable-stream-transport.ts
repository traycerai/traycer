import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostEndpointProvider } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";
import { subscribeStreamWakeReconnect } from "@/lib/host/stream-wake-reconnect";
import {
  AVAILABILITY_RECOVERY_COOLDOWN_MS,
  wireAvailabilityRecovery,
} from "@/lib/host/availability-recovery";
import { appLogger } from "@/lib/logger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export interface DurableStreamTransport {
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
   * Same teardown, with a caller-authored diagnostic reason.
   *
   * Kept on the transport rather than achieved by closing `wsStreamClient`
   * directly: wake, endpoint-change and availability wiring must be disposed
   * BEFORE the socket closes, or a close notification can race live reconnect
   * wiring. `close()` is the historical default for owners with no narrower
   * attribution.
   */
  readonly closeWithReason: (reason: string) => void;
}

interface DurableEndpointSource {
  readonly endpoint: HostEndpointProvider;
  /** The version the bound host's row reports now, or null with no row. */
  readonly hostVersion: () => string | null;
  /** Listen to directory changes, including ones that do not affect this host. */
  readonly subscribeEndpointChange: (onChange: () => void) => () => void;
}

/**
 * Builds a LONG-LIVED host stream transport for a SESSION STORE to own across
 * its warm lifetime (not a React tile). This is the ONE place "durable stream =
 * transport + auth + wake + endpoint-change re-dial + availability recovery"
 * lives: the chat, terminal, and epic session stores all build their transport
 * here, and the app-wide stream uses the same `buildHostStreamClient` +
 * reconnect primitives - so a new durable consumer cannot wire a subset (auth
 * without wake, or a socket without the endpoint-change re-dial) and silently
 * reintroduce the freeze / slow-wake / stuck-after-restart bugs this replaced.
 *
 *  - `endpoint` is read LIVE on every (re)dial, so a host that respawns on a
 *    new `websocketUrl` while the session is warm (no tile mounted to recompute
 *    a memo) reconnects to the new address instead of retrying the dead one.
 *  - `bearer` + `auth` provide UNAUTHORIZED revalidate+reconnect.
 *  - bearer-rotation forwarding pushes `credentialUpdate` frames to already-open
 *    sessions after same-user token refresh, so long-lived streams do not keep
 *    stale host-side request contexts.
 *  - wake re-dial (`window 'online'` + OS resume) is wired here.
 *  - endpoint-change re-dial: when the bound host moves to a NEW dialable
 *    endpoint while the app is awake (a Settings-page restart / re-provision -
 *    no OS sleep, no network transition), this re-dials IMMEDIATELY instead of
 *    waiting for the dropped socket to be noticed (up to the pong timeout on a
 *    half-open socket). It is the session-transport sibling of the app-wide
 *    `useReconnectStreamOnEndpointChange` nudge, keeping both scopes symmetric.
 *
 * All wiring is torn down by `close()`. If any subscription throws while wiring,
 * every already-registered subscription is disposed and the half-built socket is
 * closed before the error propagates, so a failed build never leaks a socket or
 * listeners. Callers that build a typed stream client (chat/terminal/epic) on
 * top must likewise `close()` this transport if THAT construction throws.
 */
export function openDurableStreamTransport(
  params: DurableEndpointSource & {
    readonly target: HostDirectoryEntry;
    /** The signed-in user this transport is built for (S1 cache key). */
    readonly userId: string;
    readonly bearer: BearerSourceProvider;
    readonly auth: StreamAuthRevalidator;
    readonly runnerHost: IRunnerHost;
    /**
     * Subscribes to same-user bearer rotations. The durable transport forwards the
     * event to its owned stream client so open host connections rotate credentials
     * in place via `credentialUpdate`.
     */
    readonly subscribeBearerRotation: (onRotation: () => void) => () => void;
    /**
     * Subscribes to in-place CLOUD-VERDICT changes on the live request context.
     *
     * Separate from `subscribeBearerRotation` because the events are separate:
     * a demotion rotates and withdraws at once, but the promotion back asserts a
     * verdict on a bearer that never moved, so a transport wired only to rotation
     * would stay refused by the host until something unrelated forced a redial.
     */
    readonly subscribeCloudVerdictChange: (onChange: () => void) => () => void;
    /**
     * Called (cooldown-coalesced by this module) when this transport's own
     * heartbeat evidences ITS host recovering - a session re-open after a drop,
     * or a pong after a stall-length gap - with the kind of that edge. The
     * factory routes it to `HostClient.notifyHostAvailabilityRecovered(hostId,
     * kind)` so that host's stranded unary queries refetch. This must live
     * here, not on the app-wide stream: tabs bind a `hostId` for life, so a
     * tab can heartbeat a host that is not the effective one, and only its own
     * transport ever observes that host's recovery. No host argument, because
     * the host is fixed at open time - see {@link NamedHostRecoveryTarget}.
     */
    readonly notifyRecoveredForNamedHost: (
      kind: AvailabilityRecoveryKind,
    ) => void;
  },
): AttributableDurableStreamTransport {
  const wsStreamClient = buildHostStreamClient({
    target: params.target,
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
  if (wsStreamClient === null) {
    // Two causes, both refused before any dial: a target of any kind below
    // the app's minimum host version, or a remote target whose
    // registry-published public key does not decode (a corrupt row). Unlike
    // the ordinary "no target yet" case callers already gate on before
    // opening.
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
      wireAvailabilityRecovery({
        wsStreamClient,
        target: {
          notifyRecoveredForNamedHost: params.notifyRecoveredForNamedHost,
        },
        cooldownMs: AVAILABILITY_RECOVERY_COOLDOWN_MS,
        now: () => Date.now(),
      }),
    );
  } catch (cause) {
    appLogger.error("[stream] durable transport wiring failed", {}, cause);
    // Roll back every subscription wired so far, then close the socket, so a
    // throw mid-wiring leaves nothing dangling.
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
 * Re-dials the durable transport the instant its bound host gains a NEW dialable
 * endpoint - a host restart / re-provision that moved to a new `websocketUrl`,
 * or a host that just came back `available` - instead of waiting for the dropped
 * socket to notice (up to the pong timeout on a half-open socket). The dropped
 * socket would re-dial the live `endpoint()` on its own eventually; nudging
 * skips that wait so recovery is instant, matching the app-wide stream.
 *
 * Only fires when the dialable `websocketUrl` actually MOVES to a new non-null
 * value, so the high-frequency benign directory re-emits (every
 * `onLocalHostChange` rebuilds the entry, and on desktop it crosses the IPC
 * bridge as a fresh object) do NOT churn the socket. A move to `null` (host went
 * away) is recorded but not nudged - the next non-null move fires it.
 *
 * Another version at the same address means the host was probably just
 * restarted there, which hurries a socket waiting out a backoff and leaves an
 * open one alone.
 */
function subscribeEndpointRedial(
  client: IHostStreamClient<HostStreamRpcRegistry>,
  { endpoint, hostVersion, subscribeEndpointChange }: DurableEndpointSource,
  notifyRedial: () => void,
): () => void {
  let lastWebsocketUrl = endpoint()?.websocketUrl ?? null;
  let lastVersion = hostVersion();
  return subscribeEndpointChange(() => {
    const nextWebsocketUrl = endpoint()?.websocketUrl ?? null;
    const nextVersion = hostVersion();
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
