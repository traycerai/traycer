import { useEffect } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { BrowserPermissionState } from "@traycer-clients/shared/platform/runner-host";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { useRunnerHost } from "@/providers/use-runner-host";

/**
 * The browser's permission to show alerts for this site, for Settings →
 * Alerts. Never fetched in a shell without one. The person can change it in the
 * browser's own settings, so `onChange` has it read again.
 */
export function useBrowserPermissionQuery(): UseQueryResult<BrowserPermissionState> {
  const { browserPermission } = useRunnerHost().notifications;
  const queryClient = useQueryClient();

  useEffect(() => {
    if (browserPermission === null) return;
    const subscription = browserPermission.onChange(() => {
      void queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.browserPermission(),
      });
    });
    return () => {
      subscription.dispose();
    };
  }, [browserPermission, queryClient]);

  return useQuery(
    // Not in the key for `usePushPermissionQuery`'s reason: a page has one
    // browser.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<BrowserPermissionState>({
      queryKey: runnerQueryKeys.browserPermission(),
      queryFn: () => {
        if (browserPermission === null) {
          throw new Error("Browser alerts are unavailable.");
        }
        return browserPermission.get();
      },
      enabled: browserPermission !== null,
      // The browser owns this value and moves it while the row is not mounted.
      staleTime: 0,
    }),
  );
}
