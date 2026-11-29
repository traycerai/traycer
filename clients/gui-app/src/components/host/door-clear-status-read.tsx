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
 * outstanding read, fetching or paused, began before the admission, so it is
 * cancelled first: the read that decides the page is always one begun after
 * it. Mount once, for the lifetime of the host runtime and the query client,
 * above the router.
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
          // Fetching or paused, it began before the admission. Synchronous:
          // the read is aborted and its state reverted here, so the read
          // started below is a new one rather than joining it.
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
