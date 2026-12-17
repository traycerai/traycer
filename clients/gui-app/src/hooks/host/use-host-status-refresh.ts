import { useCallback, useRef, useSyncExternalStore } from "react";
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
 * the sandbox list. `refreshing` is the directory's own read plus the two
 * queries' fetch state. A press while a refresh runs does nothing, and no read
 * cancels one already in flight (the 60 s tick's, or a press's settle).
 * `undefined` while there is no host runtime to read through.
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
  const readingDirectory = useSyncExternalStore(
    useCallback(
      (notify: () => void) => {
        if (directory === null) return () => undefined;
        const subscription = directory.onRefreshStateChange(notify);
        return () => subscription.dispose();
      },
      [directory],
    ),
    () => directory !== null && directory.isRefreshing(),
  );
  const running = useRef(false);
  const onRefresh = useCallback(async (): Promise<void> => {
    if (running.current) return;
    if (directory === null || registryKey === null || listKey === null) return;
    running.current = true;
    try {
      await Promise.all([
        directory.refresh(),
        queryClient.refetchQueries(
          { queryKey: registryKey, exact: true },
          { cancelRefetch: false },
        ),
        queryClient.refetchQueries(
          { queryKey: listKey, exact: true },
          { cancelRefetch: false },
        ),
      ]);
    } finally {
      running.current = false;
    }
  }, [directory, listKey, queryClient, registryKey]);
  return directory === null
    ? undefined
    : {
        onRefresh,
        refreshing: readingDirectory || readingRegistry + readingList > 0,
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
  const running = useRef(false);
  const onRefresh = useCallback(async (): Promise<void> => {
    if (running.current || listKey === null) return;
    running.current = true;
    try {
      await queryClient.refetchQueries(
        { queryKey: listKey, exact: true },
        { cancelRefetch: false },
      );
    } finally {
      running.current = false;
    }
  }, [listKey, queryClient]);
  return listKey === null ? undefined : { onRefresh, refreshing: reading > 0 };
}
