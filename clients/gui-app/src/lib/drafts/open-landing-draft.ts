import type { UseNavigateResult } from "@tanstack/react-router";
import { activateTabIntent, draftTabIntent } from "@/lib/tab-navigation";
import { promoteCloudDraftRead } from "@/lib/drafts/cloud-draft-read-admission";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

type NavigateFn = UseNavigateResult<string>;

/**
 * Restore a retained start-task draft from a list of them: reopen the row
 * (`openDraft` — closed:false, active, dirty+flush) then activate
 * through the tab controller so the strip item is a real activation, not a
 * source-ref that never originated there.
 */
export function openLandingDraft(navigate: NavigateFn, draftId: string): void {
  promoteCloudDraftRead(draftId);
  useLandingDraftStore.getState().openDraft(draftId);
  activateTabIntent(navigate, draftTabIntent(draftId), undefined);
}
