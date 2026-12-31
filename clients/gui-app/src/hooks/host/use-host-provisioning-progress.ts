import { useMemo } from "react";
import {
  buildHostProgressView,
  type HostProgressView,
} from "@/lib/host/host-progress-copy";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";

/**
 * What this machine's host controller is doing, read from its mutation lane
 * and from nothing else. The lane reports the same whoever asked: the
 * desktop's launch, the selection authority, or a person pressing Update or
 * Retry. A surface reading its own mutation would see only the work it
 * started itself.
 *
 * Every lane kind has wording (`buildHostProgressView`). `null` means no lane
 * is running, not "no progress yet": an accepted lane that has not reported
 * anything still returns its heading.
 */
export function useHostProvisioningProgress(): HostProgressView | null {
  const status = useRunnerHostControllerStatusQuery();
  const lane = status.data?.mutation ?? null;
  return useMemo(() => buildHostProgressView(lane), [lane]);
}
