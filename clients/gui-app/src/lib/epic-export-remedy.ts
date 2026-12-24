import type { EpicDurabilityPauseReasonV15 } from "@traycer/protocol/host/epic/subscribe";

/**
 * The pause reasons whose remedy is getting the bytes out.
 *
 * `access-revoked` is the original: the cloud will not take another byte, so
 * the local copy is all there is. `orphaned-local-edits-after-cloud-delete` is
 * the same shape from the other direction and is the ACTIONABLE half of
 * `s5-orphaned-epic-recovery` - the cloud object is gone, this host refused to
 * destroy the never-uploaded edits, and the epic is reachable again precisely
 * so the person can take them somewhere. Reaching a preserved epic and finding
 * nothing to do with it would be the dark archive with a nicer label.
 *
 * The other two paused reasons are deliberately absent: the two
 * delete-bookkeeping reasons are transient states of an epic that is not going
 * anywhere.
 */
export function exportIsTheRemedy(
  pauseReason: EpicDurabilityPauseReasonV15 | null,
): boolean {
  return (
    pauseReason === "access-revoked" ||
    pauseReason === "orphaned-local-edits-after-cloud-delete"
  );
}
