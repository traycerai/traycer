import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { retryHostStatusRead } from "@/components/host/retry-host-status-read";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { useHostBinding } from "@/lib/host";
import { subscribeDoorStateClearedByAdmission } from "@/lib/host/host-door-observer";

/**
 * When an admitted open clears a computer's door state that refused for good,
 * does what Try again does for it, whether or not a page that shows it is
 * open, if its last status read failed or a read is still outstanding. An
 * outstanding read (fetching or paused) began before admission. Cancel it
 * synchronously to abort and revert it so the retry cannot join the old read.
 * Mount once above the router for the host runtime and query client lifetime.
 */
export function DoorClearStatusRead(): null {
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  useEffect(
    () =>
      subscribeDoorStateClearedByAdmission((hostId) => {
        const { queryKey } = environmentStatusQueryOptions(
          binding,
          hostId,
          true,
        );
        const state = queryClient.getQueryState(queryKey);
        if (state !== undefined && state.fetchStatus !== "idle") {
          void queryClient.cancelQueries({ queryKey, exact: true });
        } else if (state?.status !== "error") {
          return;
        }
        retryHostStatusRead(queryClient, binding, hostId);
      }),
    [queryClient, binding],
  );
  return null;
}
