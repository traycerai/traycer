import { useEffect } from "react";
import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import type { HostControllerStatus } from "@traycer-clients/shared/platform/runner-host";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { resolveDesktopHostControllerStatusBridge } from "@/lib/windows/desktop-capabilities";
import { useRunnerHost } from "@/providers/use-runner-host";

/**
 * Pipes the canonical two-lane `HostControllerStatus` push (main process ->
 * every renderer window) into the shared TanStack Query cache entry that the
 * host gate, update banner, and Settings → Host all read. Mounted once at
 * the app root (see `traycer-app.tsx`) so every surface - and a second open
 * window - observes the same status regardless of which one submitted the
 * mutation that changed it.
 */
export function HostControllerStatusListener(): null {
  const runnerHost = useRunnerHost();
  const management = runnerHost.hostManagement;
  const queryClient = useQueryClient();

  useEffect(() => {
    if (management === null) return;
    const bridge = resolveDesktopHostControllerStatusBridge(runnerHost);
    if (bridge === null) return;
    const key = runnerQueryKeys.hostControllerStatus(management);
    const subscription = bridge.onChange((status) => {
      // A window's priming IPC read may finish after this push. Cancel
      // that query before storing the push, even for an otherwise equal
      // status. An idle host may send no further updates.
      const current = queryClient.getQueryState<HostControllerStatus>(key);
      if (current !== undefined && current.fetchStatus !== "idle") {
        void queryClient.cancelQueries({ queryKey: key, exact: true });
      }
      // A fresh timestamp alone should not re-render the status readers.
      const previous = current?.data;
      if (
        previous !== undefined &&
        replaceEqualDeep(previous, {
          ...status,
          checkedAt: previous.checkedAt,
        }) === previous
      )
        return;
      queryClient.setQueryData(key, status);
    });
    return () => {
      subscription.dispose();
    };
  }, [runnerHost, management, queryClient]);

  return null;
}
