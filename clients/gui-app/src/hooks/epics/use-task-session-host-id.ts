import { useSyncExternalStore } from "react";
import {
  getEpicSessionHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

function subscribeTaskSessions(listener: () => void): () => void {
  return getOpenEpicRegistry().subscribe(listener);
}

/** The host serving `taskId`'s open session; `null` while it names none. */
export function useTaskSessionHostId(taskId: string): string | null {
  return useSyncExternalStore(
    subscribeTaskSessions,
    () => getEpicSessionHostId(taskId),
    () => null,
  );
}
