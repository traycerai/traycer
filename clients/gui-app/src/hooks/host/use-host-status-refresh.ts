import { useCallback } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface StatusRefresh {
  readonly onRefresh: () => Promise<void>;
  readonly refreshing: boolean;
}

/**
 * Re-reads what a host picker shows: the directory, the registered hosts and
 * the sandbox list. `refreshing` is the two queries' own fetch state; the
 * button's spinner also holds until the directory read ends. `undefined`
 * while there is no host runtime to read through.
 */
export function useHostPickerRefresh(): StatusRefresh | undefined {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const directory = binding === null ? null : binding.directory;
  const auth = binding === null ? null : binding.auth;
  const registryKey =
    auth === null ? null : authQueryKeys.registeredHosts(auth, userId);
  const listKey = auth === null ? null : sandboxQueryKeys.list(auth, userId);
  const readingRegistry = useIsFetching({
    queryKey: registryKey ?? authQueryKeys.registeredHostsMissing(),
    exact: true,
  });
  const readingList = useIsFetching({
    queryKey: listKey ?? sandboxQueryKeys.listMissing(),
    exact: true,
  });
  const onRefresh = useCallback(async (): Promise<void> => {
    if (directory === null || registryKey === null || listKey === null) return;
    await Promise.all([
      directory.refresh(),
      queryClient.refetchQueries({ queryKey: registryKey, exact: true }),
      queryClient.refetchQueries({ queryKey: listKey, exact: true }),
    ]);
  }, [directory, listKey, queryClient, registryKey]);
  return directory === null
    ? undefined
    : {
        onRefresh,
        refreshing: readingRegistry + readingList > 0,
      };
}

/** Re-reads the sandbox list, which is all the Sandboxes page shows. */
export function useSandboxListRefresh(): StatusRefresh | undefined {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const auth = binding === null ? null : binding.auth;
  const listKey = auth === null ? null : sandboxQueryKeys.list(auth, userId);
  const reading = useIsFetching({
    queryKey: listKey ?? sandboxQueryKeys.listMissing(),
    exact: true,
  });
  const onRefresh = useCallback(async (): Promise<void> => {
    if (listKey === null) return;
    await queryClient.refetchQueries({ queryKey: listKey, exact: true });
  }, [listKey, queryClient]);
  return listKey === null ? undefined : { onRefresh, refreshing: reading > 0 };
}
