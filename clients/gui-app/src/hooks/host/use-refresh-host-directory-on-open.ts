import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Re-reads what a host picker's rows are drawn from when it opens: the
 * directory and the sandbox list, whose row is the record of a sandbox's state
 * and frozen. A list read already in flight is joined, never cancelled.
 */
export function useRefreshHostDirectoryOnOpen(open: boolean): void {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const directory = binding === null ? null : binding.directory;
  const auth = binding === null ? null : binding.auth;
  useEffect(() => {
    if (!open || directory === null || auth === null) {
      return;
    }
    void directory.refresh();
    void queryClient.refetchQueries(
      { queryKey: sandboxQueryKeys.list(auth, userId), exact: true },
      { cancelRefetch: false },
    );
  }, [auth, directory, open, queryClient, userId]);
}
