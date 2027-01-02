import { create } from "zustand";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

interface ReturnToDraft {
  readonly taskId: string;
  readonly historyIndex?: number;
  readonly draftId: string;
  readonly viewer: number;
  readonly userId: string;
}

export const usePhoneNotificationDraft = create<{
  readonly target: ReturnToDraft | null;
}>(() => ({ target: null }));

/** The phone can boot at / while already showing a restored draft. History
 * alone cannot tell which one was on screen when the notice opened. */
export function rememberNotificationDraft(taskId: string): void {
  const ref = selectHostFocusedRef(useTabsStore.getState());
  const userId = signedInUserId(useAuthStore.getState());
  if (ref?.kind !== "draft" || userId === null) return;
  usePhoneNotificationDraft.setState({
    target: {
      taskId,
      draftId: ref.id,
      viewer: currentViewerGeneration(),
      userId,
    },
  });
}
