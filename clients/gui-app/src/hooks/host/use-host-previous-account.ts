import { useEffect, useMemo, useRef } from "react";
import type { UseMutationResult } from "@tanstack/react-query";
import type { PreviousAccountHeld } from "@traycer-clients/shared/host-client/previous-account-words";
import {
  doorStateRefusesForGood,
  hostRefusalOf,
} from "@traycer-clients/shared/host-transport/host-door-state";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  useHostScopedMutationForClient,
  type HostScopedMutationContext,
} from "@/hooks/host/use-host-scoped-mutation";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { hostMaintenanceMutationKeys } from "@/lib/query-keys";
import { useHostDoorState } from "@/stores/host/host-door-state-store";

const READ = "host.previousAccount.read";
const REMOVE = "host.previousAccount.remove";

/**
 * Keep the last hold for this host across a restart. Re-read when its lease
 * moves. Older hosts have no previous-account card.
 */
export function useHostPreviousAccount(
  hostId: string | null,
): PreviousAccountHeld | null {
  const support = useHostMethodSupport(hostId, READ);
  const door = useHostDoorState(hostId);
  // A held host may only advertise its manifest after this read opens the door.
  const enabled =
    hostId !== null &&
    support !== false &&
    (door === null || !doorStateRefusesForGood(door.kind));
  const binding = useHostBinding();
  const client = useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
  const leaseStatus = useHostLease(hostId)?.status ?? null;
  const query = useHostQuery<HostRpcRegistry, typeof READ>({
    cacheKeyIdentity: undefined,
    client,
    method: READ,
    params: {},
    options: { enabled },
  });
  const { refetch } = query;
  const askedAtStatus = useRef(leaseStatus);
  useEffect(() => {
    if (askedAtStatus.current === leaseStatus) return;
    askedAtStatus.current = leaseStatus;
    if (enabled) void refetch();
  }, [enabled, leaseStatus, refetch]);
  if (!enabled || query.error?.code === "E_HOST_UNSUPPORTED") return null;
  // A computer stopped on an unreadable record holds nothing Remove can act
  // on, even when the last answer was a hold (Remove may have cleared it).
  if (
    query.error !== null &&
    hostRefusalOf(query.error)?.doorReason === "local_record_stalled"
  )
    return null;
  const answer = query.data;
  return answer !== undefined && answer.held ? answer : null;
}

/**
 * The acknowledgement can arrive before the purge and restart. The read
 * owns the card, including when Remove loses its reply.
 */
export function useHostPreviousAccountRemove(
  hostId: string | null,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, typeof REMOVE>,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, typeof REMOVE>,
  HostScopedMutationContext<undefined>
> {
  const client = useHostClientForHostId(hostId);
  return useHostScopedMutationForClient(client, {
    method: REMOVE,
    mutationKey: hostMaintenanceMutationKeys.previousAccountRemove(),
    errorMessage: null,
    invalidateMethods: [READ],
  });
}
