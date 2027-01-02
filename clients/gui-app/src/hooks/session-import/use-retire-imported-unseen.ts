import { useEffect } from "react";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";

/** Opening a task is what retires its imported-unseen dot. */
export function useRetireImportedUnseen(taskId: string): void {
  useEffect(() => {
    useImportedUnseenStore.getState().markSeen(taskId);
  }, [taskId]);
}
