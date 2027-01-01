import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

type CloudStatus = Pick<
  OpenEpicState,
  "hasFreshCloudSyncStatus" | "cloudSyncStatus" | "liveUpdatesDelayed"
>;

/**
 * Whether the computer that serves this task says that it has no connection to
 * the cloud. `reconnecting` doesn't say so: it also stands for a change that
 * the cloud answered with an error and that is sent again.
 */
function isTaskCloudDown(state: CloudStatus): boolean {
  return (
    state.hasFreshCloudSyncStatus && state.cloudSyncStatus === "disconnected"
  );
}

/**
 * Whether a request that didn't reach the cloud failed for want of a
 * connection. A computer that loses it while the task is open stays
 * `connected` and only reports its live updates as delayed.
 */
export function isTaskCloudCutOff(state: CloudStatus): boolean {
  return (
    isTaskCloudDown(state) ||
    (state.hasFreshCloudSyncStatus && state.liveUpdatesDelayed)
  );
}

export function useTaskCloudDown(): boolean {
  return useMaybeEpicStore(isTaskCloudDown, false);
}

export function useTaskCloudCutOff(): boolean {
  return useMaybeEpicStore(isTaskCloudCutOff, false);
}
