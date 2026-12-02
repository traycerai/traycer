import { useEffect, useMemo, useRef } from "react";
import {
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { HostPreviousAccountReadResponse } from "@traycer/protocol/host/previous-account";
import type { PreviousAccountHeld } from "@traycer-clients/shared/host-client/previous-account-words";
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
import { hostMaintenanceMutationKeys, hostQueryKeys } from "@/lib/query-keys";

const READ = "host.previousAccount.read";
const REMOVE = "host.previousAccount.remove";

/**
 * What `hostId` still holds for the previous account, or `null` when it holds
 * nothing, cannot say (a host that predates the method), or has not answered.
 *
 * Asked once its handshake lists the method, and again whenever its lease
 * moves: a host comes up held only at a start, and a start is a lease move.
 * A held host answers this read and `host.status` only, so this is the one
 * question the app can ask it.
 */
export function useHostPreviousAccount(
  hostId: string | null,
): PreviousAccountHeld | null {
  const supported = useHostMethodSupport(hostId, READ) === true;
  const enabled = hostId !== null && supported;
  // Named, never the following client, and none until the host lists the
  // method: the window narrator reads this at the app root, where a harness or
  // the web shell may mount no host runtime.
  const binding = useHostBinding();
  const client = useMemo(
    () =>
      hostId === null || !supported
        ? null
        : resolveNamedHostClient(binding, hostId),
    [binding, hostId, supported],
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
  const answer = query.data;
  return answer !== undefined && answer.held ? answer : null;
}

const NOT_HELD: HostPreviousAccountReadResponse = { held: false };

/**
 * Remove… on the card and in Settings › Host. `removed`: the host clears and
 * restarts itself, and the app reconnects as for any restart. `not_held`:
 * nothing is held. Either way the card is put away at once; `failed` keeps
 * it, and the press can be repeated.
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
  const queryClient = useQueryClient();
  return useHostScopedMutationForClient(client, {
    method: REMOVE,
    mutationKey: hostMaintenanceMutationKeys.previousAccountRemove(),
    errorMessage: null,
    invalidateMethods: [],
    onSuccess: async (answer, _request, sentTo) => {
      if (sentTo === null || answer.outcome === "failed") return;
      const queryKey = hostQueryKeys.method<HostRpcRegistry, typeof READ>(
        sentTo,
        READ,
        {},
      );
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, NOT_HELD);
    },
  });
}
