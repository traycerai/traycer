import { withListTrigger } from "@/lib/list-reads";
import { useContext, useEffect } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The directory omits computers with changed keys. Have the registry query
 * join the same read so Settings can show them for verification immediately.
 * The sandbox list supplies each sandbox's state. Never cancel a pending read.
 */
export function useRefreshHostDirectoryOnOpen(open: boolean): void {
  const binding = useHostBinding();
  // A surface drawn outside a query client has no list to read.
  const queryClient = useContext(QueryClientContext);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const directory = binding === null ? null : binding.directory;
  const auth = binding === null ? null : binding.auth;
  useEffect(() => {
    if (!open || directory === null || auth === null) {
      return;
    }
    void directory.refresh();
    if (queryClient === undefined) return;
    void withListTrigger(queryClient, "registry-query:mount", () =>
      queryClient.refetchQueries(
        { queryKey: authQueryKeys.registeredHosts(auth, userId), exact: true },
        { cancelRefetch: false },
      ),
    );
    void withListTrigger(queryClient, "sandbox-query:mount", () =>
      queryClient.refetchQueries(
        { queryKey: sandboxQueryKeys.list(auth, userId), exact: true },
        { cancelRefetch: false },
      ),
    );
  }, [auth, directory, open, queryClient, userId]);
}
