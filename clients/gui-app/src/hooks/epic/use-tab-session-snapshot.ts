import { useCallback, useSyncExternalStore } from "react";
import {
  getEpicSessionController,
  type EpicSessionTabSnapshot,
} from "@/lib/registries/epic-session-controller";

/** One open tab's session as this window holds it, read without showing the tab. */
export function useTabSessionSnapshot(
  epicId: string,
  tabId: string,
): EpicSessionTabSnapshot {
  const controller = getEpicSessionController();
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const read = useCallback(
    () => controller.readTabSnapshot(epicId, tabId),
    [controller, epicId, tabId],
  );
  return useSyncExternalStore(subscribe, read);
}
