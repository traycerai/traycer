import type { QueryClient } from "@tanstack/react-query";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";

type ProvidersListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>;

/**
 * Commits the one authoritative providers snapshot only after cancelling the
 * ordinary list observer that could otherwise publish an older raw response.
 */
export async function commitAuthoritativeProvidersList(args: {
  readonly queryClient: QueryClient;
  readonly hostId: string;
  readonly update: () => ProvidersListResponse;
}): Promise<void> {
  const queryKey = providersListQueryKey(args.hostId);
  await args.queryClient.cancelQueries({ queryKey, exact: true });
  args.queryClient.setQueryData(queryKey, args.update());
  await invalidateProviderDependents(args.queryClient, args.hostId);
}

/** Apply a partial provider reply while the last complete list read succeeded. */
export function patchSuccessfulProvidersList(
  queryClient: QueryClient,
  hostId: string,
  update: (previous: ProvidersListResponse) => ProvidersListResponse,
): ProvidersListResponse | undefined {
  const queryKey = providersListQueryKey(hostId);
  const current = queryClient.getQueryState<ProvidersListResponse>(queryKey);
  if (current?.status !== "success" || current.data === undefined)
    return undefined;
  // Partial writes do not refresh the full list's sign-in observations.
  queryClient.setQueryData(queryKey, update(current.data), {
    updatedAt: current.dataUpdatedAt,
  });
  return current.data;
}

export async function commitProvidersListPatch(args: {
  readonly queryClient: QueryClient;
  readonly hostId: string;
  readonly update: (previous: ProvidersListResponse) => ProvidersListResponse;
}): Promise<void> {
  const { queryClient, hostId, update } = args;
  const queryKey = providersListQueryKey(hostId);
  if (queryClient.getQueryState(queryKey)?.status !== "error") {
    await queryClient.cancelQueries({ queryKey, exact: true });
    patchSuccessfulProvidersList(queryClient, hostId, update);
  }
  await invalidateProviderDependents(queryClient, hostId);
}

export async function invalidateProviderDependents(
  queryClient: QueryClient,
  hostId: string,
): Promise<void> {
  await Promise.all(
    PROVIDER_INVALIDATIONS.filter((method) => method !== "providers.list").map(
      (method) =>
        queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(hostId, method),
        }),
    ),
  );
}
