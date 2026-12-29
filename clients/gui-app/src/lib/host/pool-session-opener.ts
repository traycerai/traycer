import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  processReconnectEngine,
  type StreamRebuildPacer,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  hasOpenRemoteSession,
  redialRemoteSessionsFor,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { isMobileApp } from "@/lib/mobile-app";
import { forgetKeptRefusalFor } from "@/lib/host/host-messenger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Auth contexts for which the pool's opening `host.status` has already been
 * dispatched. Keyed by `RequestContext` reference so `HostRuntimeProvider`
 * (the spine) and `<PoolSessionMount />` (the subtree requester) share one
 * open per context without sending a duplicate call, while a fresh context
 * for the same user opens the replacement session.
 */
const openedContexts = new WeakSet<RequestContext>();

// A brief admission stops the watcher. Only a new context or a healthy
// lifetime should reset the streak of quick terminal closes.
const poolPacers = new WeakMap<RequestContext, StreamRebuildPacer>();

function poolPacerFor(context: RequestContext): StreamRebuildPacer {
  let pacer = poolPacers.get(context);
  if (pacer === undefined) {
    pacer = processReconnectEngine().createRebuildPacer();
    poolPacers.set(context, pacer);
  }
  return pacer;
}

/**
 * Starts the build's server pool session for the current cloud-authorized
 * request context if it has not already been opened for that context.
 */
export function openPoolSessionIfNeeded(
  hostClient: HostClient<HostRpcRegistry>,
): void {
  if (readProcessHostRpcTierPlan().pool === null) {
    return;
  }
  const { status, contextMetadata } = useAuthStore.getState();
  if (!authorizesCloudCapability(status) || contextMetadata === null) {
    return;
  }
  const requestContext = hostClient.getRequestContext();
  if (requestContext === null || openedContexts.has(requestContext)) {
    return;
  }
  openedContexts.add(requestContext);
  if (isMobileApp()) {
    poolPacerFor(requestContext).markBuilt(Date.now(), POOL_HOST_ID);
  }
  // The outcome is the session's, reported through its own availability
  // and manifest; a failed first call leaves the binding redialing.
  resolvePoolTierHostClient(hostClient)
    .request("host.status", {})
    .catch(() => undefined);
}

/**
 * Clears the open mark for `requestContext` when cloud authorization drops so
 * a later recovery that rotates the same context in place re-opens the pool.
 */
export function clearPoolSessionOpenState(
  requestContext: RequestContext | null,
): void {
  if (requestContext !== null) {
    openedContexts.delete(requestContext);
  }
}

/**
 * Recovers the build's server pool session on wake/network return or an
 * explicit Retry: if an open session is parked on reconnect backoff it dials
 * immediately; if the session closed terminally (and did not refuse this
 * app's version) its kept refusal is cleared and a fresh dial starts.
 */
export function recoverPoolSession(
  hostClient: HostClient<HostRpcRegistry>,
  reason: string,
): void {
  if (readProcessHostRpcTierPlan().pool === null) {
    return;
  }
  const { status, contextMetadata } = useAuthStore.getState();
  if (!authorizesCloudCapability(status) || contextMetadata === null) {
    return;
  }
  if (poolSessionPresence.refusesAppVersion(POOL_HOST_ID)) {
    return;
  }
  if (hasOpenRemoteSession(POOL_HOST_ID, contextMetadata.userId)) {
    redialRemoteSessionsFor(POOL_HOST_ID, reason);
    return;
  }
  forgetKeptRefusalFor(POOL_HOST_ID);
  clearPoolSessionOpenState(hostClient.getRequestContext());
  openPoolSessionIfNeeded(hostClient);
}

/**
 * A task waiting for its first serving peer has no session of its own to
 * reconnect. A terminal close leaves the initial context marked open, so
 * rebuild the pool on that edge. Ordinary drops keep an open session with
 * its own reconnect schedule.
 */
export function watchClosedPoolSession(
  hostClient: HostClient<HostRpcRegistry>,
  context: RequestContext,
): () => void {
  if (readProcessHostRpcTierPlan().pool === null) return () => undefined;
  const pacer = poolPacerFor(context);
  let timer: number | null = null;
  const missing = () =>
    !hasOpenRemoteSession(POOL_HOST_ID, context.identity.userId) &&
    !poolSessionPresence.refusesAppVersion(POOL_HOST_ID);
  const check = (): void => {
    if (timer !== null || !missing()) return;
    timer = window.setTimeout(() => {
      timer = null;
      if (!missing()) return;
      recoverPoolSession(hostClient, "pool-session-closed");
    }, pacer.nextRebuildDelayMs(Date.now()));
  };
  const unsubscribe = subscribeRemoteSessionReadiness(check);
  check();
  return () => {
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
}
