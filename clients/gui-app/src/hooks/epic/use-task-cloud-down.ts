import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

type CloudStatus = Pick<
  OpenEpicState,
  "hasFreshCloudSyncStatus" | "cloudSyncStatus"
>;

/**
 * Whether the computer that serves this task says that it has no connection to
 * the cloud. `reconnecting` doesn't say so: it also stands for a change that
 * the cloud answered with an error and that is sent again. Nor do delayed live
 * updates, since other requests can still reach the cloud.
 */
function isTaskCloudDown(state: CloudStatus): boolean {
  return (
    state.hasFreshCloudSyncStatus && state.cloudSyncStatus === "disconnected"
  );
}

export function useTaskCloudDown(): boolean {
  return useMaybeEpicStore(isTaskCloudDown, false);
}
