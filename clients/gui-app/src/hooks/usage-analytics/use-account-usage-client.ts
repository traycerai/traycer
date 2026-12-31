import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  isTeamComputer,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import {
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export interface AccountUsageClient {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly activeHostId: string | null;
  readonly viaPool: boolean;
  readonly cloudAuthorized: boolean;
  /** Team computer is serving while cloud is authorized, so account usage routes through pool. */
  readonly needsPool: boolean;
}

/**
 * Resolves the host client that may read account-scoped usage (`host.usage.*`).
 * A team computer's credential cannot represent a member's account, so team
 * sessions route account usage reads through the personal pool when available.
 */
export function useAccountUsageClient(): AccountUsageClient {
  const addressableHostId = useAddressableHostId();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const surfaceClient = useHostClient();
  const computer = useRequesterHost(surfaceClient);
  const needsPool =
    cloudAuthorized && computer !== null && isTeamComputer(computer);
  const poolServes = useServingPeerHostId() === POOL_HOST_ID;
  const viaPool = poolServes || needsPool;
  const noPool = needsPool && readProcessHostRpcTierPlan().pool === null;
  const activeHostId = viaPool ? POOL_HOST_ID : addressableHostId;
  const binding = useHostBinding();
  const client = useMemo(() => {
    if (!viaPool) return surfaceClient;
    if (noPool) return null;
    return resolveNamedHostClient(binding, POOL_HOST_ID);
  }, [binding, viaPool, noPool, surfaceClient]);
  return {
    client,
    activeHostId,
    viaPool,
    cloudAuthorized,
    needsPool,
  };
}
