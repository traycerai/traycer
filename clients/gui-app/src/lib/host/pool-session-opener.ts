import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  hasOpenRemoteSession,
  redialRemoteSessionsFor,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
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
