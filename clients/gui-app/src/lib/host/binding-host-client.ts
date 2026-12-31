import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

/**
 * Use a subtree's pinned client before considering the app-wide selection. Only
 * a string names a host. Mocks can omit hostId, so a null check alone would
 * mistake undefined for a pin.
 *
 * Calling createRequesterForHostId on the pinned proxy
 * falls through `Reflect.get` to the spine. Every host-scoped panel in the app
 * must preserve the pin when resolving its subtree client.
 *
 * Keep useHostBinding at the call site and pass its result explicitly. A hook
 * here would bypass tests that override the consumer's import and could
 * silently return null outside a provider.
 */
export function resolveSubtreeHostClient(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  effectiveHostId: string | null,
): HostClient<HostRpcRegistry> | null {
  if (binding === null) {
    return null;
  }
  if (typeof binding.hostId === "string") {
    return binding.hostClient;
  }
  return binding.hostClient.createRequesterForHostId(effectiveHostId);
}

/**
 * Resolve the app-wide host even inside a pinned subtree. This relies on
 * createRequesterForHostId passing through the proxy to the shared client.
 * Preserve that behavior when changing subtree resolution.
 */
export function resolveAppWideHostClient(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  effectiveHostId: string | null,
): HostClient<HostRpcRegistry> | null {
  if (binding === null) {
    return null;
  }
  return binding.hostClient.createRequesterForHostId(effectiveHostId);
}

/**
 * Resolve the caller's explicit ID through the shared live directory even when
 * a pinned subtree supplies the client.
 */
export function resolveNamedHostClient(
  binding: Pick<HostRuntimeBinding<HostRpcRegistry>, "hostClient"> | null,
  hostId: string,
): HostClient<HostRpcRegistry> | null {
  if (binding === null) {
    return null;
  }
  return binding.hostClient.createRequesterForHostId(hostId);
}

/**
 * The build plan chooses the requester for account-wide and pool-only calls. A
 * pool is dialable without a serving computer. Only builds without a pool
 * use the surface client here.
 *
 * Dispatch chooses who answers each call. An eligible computer can serve a
 * negotiated method. Otherwise the pool answers in pool builds. Keys and
 * capabilities must follow that peer via hostRpcServingTierHostId.
 */
export function resolvePoolTierHostClient(
  surfaceClient: HostClient<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  if (readProcessHostRpcTierPlan().pool === null) {
    return surfaceClient;
  }
  return surfaceClient.createRequesterForHostId(POOL_HOST_ID);
}
