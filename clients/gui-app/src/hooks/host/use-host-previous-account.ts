import { useEffect } from "react";
import {
  queryOptions,
  skipToken,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { PreviousAccountHeld } from "@traycer-clients/shared/host-client/previous-account-words";
import {
  doorStateRefusesForGood,
  hostRefusalOf,
} from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { hostMaintenanceMutationKeys, queryKeys } from "@/lib/query-keys";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

const READ = "host.previousAccount.read";

export function useHostPreviousAccount(
  hostId: string | null,
): PreviousAccountHeld | null {
  const binding = useHostBinding();
  const client =
    hostId === null ? null : resolveNamedHostClient(binding, hostId);
  const readiness = useReactiveHostReadiness(client);
  const door = useHostDoorState(hostId);
  const enabled =
    readiness.canExecute &&
    (door === null || !doorStateRefusesForGood(door.kind));
  const key = [
    ...queryKeys.hostMethodScope(hostId, READ),
    readiness.requestContextUserId,
  ];
  const queryClient = useQueryClient();
  const query = useQuery(
    queryOptions({
      queryKey: key,
      queryFn:
        client === null
          ? skipToken
          : ({ signal }) => client.requestWithSignal(READ, {}, signal),
      enabled,
      retry: false,
    }),
  );
  const { data, error, refetch, isFetching } = query;
  const readCount =
    (queryClient.getQueryState(key)?.dataUpdateCount ?? 0) +
    query.errorUpdateCount;
  const shouldPoll =
    enabled && data?.held !== false && !hidesHold(error) && readCount < 30;
  useEffect(() => {
    if (!shouldPoll || isFetching) return;
    const timer = setTimeout(() => {
      void refetch({ cancelRefetch: false });
    }, 2_000);
    return () => clearTimeout(timer);
  }, [shouldPoll, isFetching, refetch, readCount]);
  return enabled && data?.held === true && !hidesHold(error) ? data : null;
}

function hidesHold(error: Error | null): boolean {
  if (!(error instanceof HostRpcError)) return false;
  return (
    isUnservedMethodCode(error.code) ||
    error.code === "FORBIDDEN" ||
    error.code === "E_ROLE_FORBIDDEN" ||
    hostRefusalOf(error)?.doorReason === "local_record_stalled"
  );
}

export function useHostPreviousAccountRemove(hostId: string) {
  const client = resolveNamedHostClient(useHostBinding(), hostId);
  return useHostScopedMutationForClient(client, {
    method: "host.previousAccount.remove",
    mutationKey: hostMaintenanceMutationKeys.previousAccountRemove(),
    errorMessage: null,
    invalidateMethods: [READ],
  });
}
