import { useRef } from "react";
import {
  type QueryClient,
  useQueryClient,
  useMutation,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  IHostManagement,
  IRunnerHost,
  TraycerUninstallResult,
} from "@traycer-clients/shared/platform/runner-host";
import { readLocalHostSnapshot } from "@/components/settings/panels/host-settings-panel-hooks";
import { useRunnerHost } from "@/providers/use-runner-host";
import { runnerMutationKeys, runnerQueryKeys } from "@/lib/query-keys";
import { toastHostRepairDeclined } from "@/lib/host-restart-toast";
import { toastFromRunnerError } from "@/lib/runner-error-toast";

/**
 * In-app "Remove Traycer" (Settings → General → Danger Zone). Stops + removes
 * the host service, host install, and (on macOS) the SMAppService login item,
 * and marks the device removed-by-user so the host is not auto-reinstalled
 * when it goes unreachable. All `~/.traycer` user data is preserved.
 *
 * Returns the raw mutation result so the Danger Zone can drive `isPending`
 * and switch to its success/quit state from `isSuccess`.
 */
export function useRunnerUninstallTraycer(): UseMutationResult<
  TraycerUninstallResult,
  Error,
  void
> {
  const runnerHost = useRunnerHost();
  const { hostManagement } = runnerHost;
  const queryClient = useQueryClient();
  const writesBeforeRef = useRef(0);
  return useMutation<TraycerUninstallResult>({
    mutationKey: runnerMutationKeys.uninstallTraycer(),
    mutationFn: () => {
      if (hostManagement === null) {
        return Promise.reject(
          new Error("Removing Traycer is not available on this platform."),
        );
      }
      writesBeforeRef.current = removedWrites(queryClient, hostManagement);
      return hostManagement.uninstallTraycer();
    },
    // `declined` is main's refusal - a host started in a terminal, another
    // Traycer process holding the lock - and it removed NOTHING (not even the
    // removed-by-user mark), so it is a notice with main's own words rather
    // than a failure, and the row stays on Remove Traycer.
    onSuccess: async (result) => {
      if (result.kind === "declined") {
        toastHostRepairDeclined("Remove Traycer", result.message);
        return;
      }
      if (hostManagement === null) return;
      // The desktop can answer well after the removal ended. A Reinstall since
      // then, here or in another window, cleared the saved removal.
      const saved = await hostManagement.getRemovalState().catch(() => null);
      const cleared = saved?.removedByUser === false;
      // A host that came up since the click and still runs is newer too. One
      // that is gone again is the one this removal stopped.
      const cameUp =
        removedWrites(queryClient, hostManagement) > writesBeforeRef.current;
      if (cameUp && (cleared || hostRuns(runnerHost))) return;
      // A cleared removal ends an earlier attempt's result too.
      queryClient.setQueryData(
        runnerQueryKeys.traycerRemoved(hostManagement),
        cleared ? null : result,
      );
    },
    onSettled: () => {
      if (hostManagement !== null)
        void queryClient.invalidateQueries({
          queryKey: runnerQueryKeys.hostRemovalState(hostManagement),
        });
    },
    onError: (error) =>
      toastFromRunnerError(error, "Couldn't remove Traycer's components."),
  });
}

function hostRuns(runnerHost: IRunnerHost): boolean {
  const snapshot = readLocalHostSnapshot(runnerHost);
  return snapshot !== null && snapshot.websocketUrl.length > 0;
}

/** Moves each time a host comes up here, or a Reinstall clears the removal. */
function removedWrites(
  queryClient: QueryClient,
  management: IHostManagement,
): number {
  return (
    queryClient.getQueryState(runnerQueryKeys.traycerRemoved(management))
      ?.dataUpdateCount ?? 0
  );
}
