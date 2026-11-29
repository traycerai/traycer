import type { HandoffOwnerWatch } from "@/stores/composer/staged-sandbox-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

/**
 * Whether the landing draft's tab is open in this window, whether or not its
 * composer is mounted: not closed, retired, or moved to another window.
 */
export function landingDraftOpen(draftId: string | null): boolean {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  return draft !== undefined && isOpenLandingDraft(draft);
}

/**
 * Says when the landing draft that holds a stage is gone
 * ({@link landingDraftOpen} turns false), not when its composer unmounts for
 * another draft or an evicted page.
 */
export function watchLandingDraftOpen(
  draftId: string | null,
): HandoffOwnerWatch {
  return (onGone) => {
    if (!landingDraftOpen(draftId)) {
      onGone();
      return () => undefined;
    }
    return useLandingDraftStore.subscribe(() => {
      if (!landingDraftOpen(draftId)) onGone();
    });
  };
}
