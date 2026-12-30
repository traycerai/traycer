import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** Whether the computer that serves this task says that it has no connection to the cloud. */
export function isTaskCloudDown(
  state: Pick<OpenEpicState, "hasFreshCloudSyncStatus" | "cloudSyncStatus">,
): boolean {
  return state.hasFreshCloudSyncStatus && state.cloudSyncStatus !== "connected";
}

export function useTaskCloudDown(): boolean {
  return useMaybeEpicStore(isTaskCloudDown, false);
}
