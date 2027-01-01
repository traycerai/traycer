import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * The pool's client for what the cloud keeps for the signed-in person, once it
 * is ready. `null` in a build with no pool and without a verified session.
 */
export function usePoolViewerClient(): {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly viewer: string | null;
} {
  const binding = useHostBinding();
  // Without a pool the tier resolver returns the surface computer, which is
  // not the one to ask.
  const client = usePoolTierHostClient(
    readProcessHostRpcTierPlan().pool !== null
      ? (binding?.hostClient ?? null)
      : null,
  );
  const readiness = useReactiveHostReadiness(client);
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const ready =
    authorized &&
    viewer !== null &&
    readiness.canExecute &&
    readiness.hostId === POOL_HOST_ID &&
    readiness.requestContextUserId === viewer;
  return { client: ready ? client : null, viewer };
}
