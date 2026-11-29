import type { HandoffOwnerWatch } from "@/stores/composer/staged-sandbox-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

/**
 * Says when the landing draft that holds a stage is gone: closed, retired, or
 * no longer in this window (moved to another), not when its composer
 * unmounts for another draft or an evicted page.
 */
export function watchLandingDraftOpen(
  draftId: string | null,
): HandoffOwnerWatch {
  return (onGone) => {
    const open = (): boolean => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      return draft !== undefined && isOpenLandingDraft(draft);
    };
    if (!open()) {
      onGone();
      return () => undefined;
    }
    return useLandingDraftStore.subscribe(() => {
      if (!open()) onGone();
    });
  };
}
