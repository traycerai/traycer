import { useCallback, useEffect, useRef } from "react";
import { useHostClient, useHostDirectory } from "@/lib/host";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import {
  openDurableStreamTransport,
  type AttributableDurableStreamTransport,
  type NewHostKeys,
} from "@/lib/host/durable-stream-transport";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { settleSharedSessionAttempt } from "@/hooks/host/use-host-stream-client-for";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Returns a referentially-STABLE opener that a session store calls to build the
 * durable transport for a given `hostId` (chat and terminal both use it).
 *
 * The opener is invoked by a session store that OUTLIVES the tile that created
 * it - warm lease-free sessions, and chat's `retry()` long after first render.
 * Every dependency is therefore read through a ref refreshed each render, so a
 * (re)build always wires the LIVE auth revalidator, runner host, credential
 * source, and host directory - never values captured at the render that first
 * created the session. This is why the chat/terminal acquire effects do NOT
 * need these in their dependency arrays: a stale capture is impossible.
 */
export function useDurableStreamTransportFactory(
  onNewKeys: NewHostKeys,
): (hostId: string) => AttributableDurableStreamTransport {
  const directory = useHostDirectory();
  const globalClient = useHostClient();
  const runnerHost = useRunnerHost();
  const auth = useStreamAuthRevalidator();
  const liveRef = useRef({ directory, globalClient, runnerHost, auth });
  useEffect(() => {
    liveRef.current = { directory, globalClient, runnerHost, auth };
  });
  return useCallback(
    (hostId: string) => {
      const target = liveRef.current.directory.findById(hostId);
      if (target === null) {
        // The durable session registries only invoke this opener once their own
        // readiness gate (`hostStreamTransportKeyFor`) has already confirmed a
        // dialable directory entry for `hostId` exists — an absent entry here
        // would mean that gate and the directory disagreed, which is a bug in
        // the caller, not a runtime condition to degrade gracefully from.
        throw new Error(`No directory entry for host ${hostId}`);
      }
      const userId = liveRef.current.globalClient.getRequestContextUserId();
      if (userId === null) {
        // Same gate as above (`hostStreamTransportKeyFor`) also confirms a
        // bound user before this opener runs - a null here is likewise a
        // caller-gate bug, not a runtime condition to degrade from.
        throw new Error(`No signed-in user for host ${hostId}`);
      }
      return openDurableStreamTransport({
        target,
        userId,
        onNewKeys,
        endpoint: () =>
          dialableHostEndpoint(liveRef.current.directory.findById(hostId)),
        row: () => liveRef.current.directory.findById(hostId),
        signedInUserId: () =>
          liveRef.current.globalClient.getRequestContextUserId(),
        isAdmitted: (row) => {
          const directory: IHostDirectoryService = liveRef.current.directory;
          return (
            directory.registrationOf?.(row) !== null &&
            !directory.hasMovedOn?.(row)
          );
        },
        bearer: () =>
          liveRef.current.globalClient.getRequestContext()?.credentials ?? null,
        auth: liveRef.current.auth,
        runnerHost: liveRef.current.runnerHost,
        subscribeBearerRotation: (onRotation) =>
          liveRef.current.globalClient.onBearerRotated(onRotation),
        subscribeCloudVerdictChange: (onChange) =>
          liveRef.current.globalClient.onCloudVerdictChanged(onChange),
        // Fires on any directory change; `openDurableStreamTransport` filters it
        // down to a genuine endpoint MOVE for THIS `hostId` before re-dialing,
        // so a host restart / re-provision reconnects the session at once
        // instead of waiting out the pong timeout on a half-open socket.
        subscribeEndpointChange: (onChange) => {
          const subscription = liveRef.current.directory.onChange(onChange);
          return () => subscription.dispose();
        },
        // Recovery evidence targets THIS tab's host, not the effective one: a
        // tab's queries are keyed by its own `hostId`, and only this transport
        // heartbeats that host when it is not the current selection. The member
        // names no host because `hostId` is captured at open time; the kind is
        // the transport's, passed through untouched.
        notifyRecoveredForNamedHost: (kind) =>
          liveRef.current.globalClient.notifyHostAvailabilityRecovered(
            hostId,
            kind,
          ),
      });
    },
    [onNewKeys],
  );
}

/**
 * Returns a stable function that brings the shared session the durable
 * transport for `hostId` would ride on to the end of one attach attempt
 * ({@link settleSharedSessionAttempt}), built from the same live inputs as
 * {@link useDurableStreamTransportFactory}. A host with no directory entry or
 * no signed-in user has no session to bring up: `"settled"`, with nothing
 * recorded.
 */
export function useSharedSessionAttempt(): (
  hostId: string,
  signal: AbortSignal,
) => Promise<"settled" | "not-shared"> {
  const directory = useHostDirectory();
  const globalClient = useHostClient();
  const runnerHost = useRunnerHost();
  const auth = useStreamAuthRevalidator();
  const liveRef = useRef({ directory, globalClient, runnerHost, auth });
  useEffect(() => {
    liveRef.current = { directory, globalClient, runnerHost, auth };
  });
  return useCallback(async (hostId: string, signal: AbortSignal) => {
    const target = liveRef.current.directory.findById(hostId);
    const userId = liveRef.current.globalClient.getRequestContextUserId();
    if (target === null || userId === null) return "settled";
    return settleSharedSessionAttempt(
      {
        target,
        endpoint: () =>
          dialableHostEndpoint(liveRef.current.directory.findById(hostId)),
        bearer: () =>
          liveRef.current.globalClient.getRequestContext()?.credentials ?? null,
        cloudAuthorized: () =>
          authorizesCloudCapability(useAuthStore.getState().status),
        authnBaseUrl: liveRef.current.runnerHost.authnBaseUrl,
        auth: liveRef.current.auth,
        hostTokens: liveRef.current.runnerHost.hostTokens,
        userId,
        proactiveWakeEligible: true,
        autoStart: true,
        watchHostTokens: true,
      },
      signal,
    );
  }, []);
}
