import {
  useDraftTaskReservation,
  type TaskReservation,
} from "@/stores/home/pending-task";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * The task the focused draft's pending Send shows in its tab, or `null`. Until
 * its create is answered, that task is the surface on screen.
 */
export function useFocusedDraftTask(): TaskReservation | null {
  const draftId = useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return focused?.kind === "draft" ? focused.id : null;
  });
  return useDraftTaskReservation(draftId);
}
