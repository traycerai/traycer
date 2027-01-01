import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { BrowserPermissionState } from "@traycer-clients/shared/platform/runner-host";
import {
  runnerMutationKeys,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useRunnerHost } from "@/providers/use-runner-host";

/** Asks the browser to allow alerts. Its answer is read again, not cached here. */
export function useBrowserPermissionRequestMutation(): UseMutationResult<
  BrowserPermissionState,
  Error,
  void
> {
  const { browserPermission } = useRunnerHost().notifications;
  const queryClient = useQueryClient();
  return useMutation<BrowserPermissionState>({
    mutationKey: runnerMutationKeys.browserPermissionRequest(),
    mutationFn: () => {
      if (browserPermission === null) {
        throw new Error("Browser alerts are unavailable.");
      }
      return browserPermission.request();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.browserPermission(),
      });
    },
    onError: (error) =>
      toastFromRunnerError(error, "Couldn't ask for notification permission"),
  });
}
