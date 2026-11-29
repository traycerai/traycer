import type { UseNavigateResult } from "@tanstack/react-router";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { PoolDraftOpen } from "@/lib/drafts/pool-drafts";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { installAcknowledgedWholeDraft } from "@/lib/drafts/save-unsent-whole-draft";
import { activateTabIntent, draftTabIntent } from "@/lib/tab-navigation";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

type NavigateFn = UseNavigateResult<string>;

/**
 * Restore a retained start-task draft from a list of them: reopen the row
 * (`openDraft` — closed:false, active, dirty+flush) then activate
 * through the tab controller so the strip item is a real activation, not a
 * source-ref that never originated there.
 */
export function openLandingDraft(navigate: NavigateFn, draftId: string): void {
  useLandingDraftStore.getState().openDraft(draftId);
  activateTabIntent(navigate, draftTabIntent(draftId), undefined);
}

type WholeDraftOpen = Extract<PoolDraftOpen, { kind: "whole" }>;

/** Prepare the existing Start Page editor for either a list or receipt Open. */
export function restoreLandingDraftForOpen(opened: WholeDraftOpen): boolean {
  const { accountId, draftId, scopeId, ownerHostId } = opened.row.identity;
  if (
    opened.row.row.kind !== "landing" ||
    ownerHostId !== POOL_HOST_ID ||
    opened.head.hostLocal.hostId !== POOL_HOST_ID ||
    opened.head.surfaceKind !== "landing"
  )
    return false;
  const current = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  if (
    current !== undefined &&
    (current.wholeDraftOwnerUserId !== accountId ||
      current.wholeDraftDeleted === true)
  )
    return false;
  return installAcknowledgedWholeDraft(draftId, opened.head, {
    settings: opened.settings,
    sha256: opened.sha256,
    scopeId,
  });
}

/** A returned copy may already be present via the ACK that created the receipt. */
export function readReturnedLandingDraft(
  draftId: string,
  userId: string | null,
): LandingDraftTab | undefined {
  if (landingDraftIsRetired(draftId)) return undefined;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (
    draft?.wholeDraftAnnotations !== undefined &&
    (draft.wholeDraftOwnerUserId !== userId ||
      draft.wholeDraftHeadSha256 === undefined ||
      draft.wholeDraftDeleted === true)
  )
    return undefined;
  return draft;
}
