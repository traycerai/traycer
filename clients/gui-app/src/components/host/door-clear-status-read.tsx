import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { useHostBinding } from "@/lib/host";
import { subscribeDoorStateClearedByAdmission } from "@/lib/host/host-door-observer";

/**
 * Reads a computer's status once more when an admitted open clears its door
 * state while its last status read is a stored error, whether or not a page
 * that shows it is open: that error is out of date from this moment, and a
 * page showing it from its row keeps its own read disabled. Mount once per
 * window.
 */
export function DoorClearStatusRead(): null {
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  useEffect(
    () =>
      subscribeDoorStateClearedByAdmission((hostId) => {
        const options = environmentStatusQueryOptions(binding, hostId, true);
        if (queryClient.getQueryState(options.queryKey)?.status !== "error")
          return;
        void queryClient
          .fetchQuery({ ...options, staleTime: 0 })
          .catch(() => undefined);
      }),
    [queryClient, binding],
  );
  return null;
}
