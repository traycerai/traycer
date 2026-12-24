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

/** The pool's client for the signed-in person's cloud drafts, once it is ready. */
export function usePoolDraftClient(): {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly viewer: string | null;
} {
  const binding = useHostBinding();
  // Without a pool the tier resolver returns the surface computer. It
  // cannot answer for another computer's published drafts.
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
