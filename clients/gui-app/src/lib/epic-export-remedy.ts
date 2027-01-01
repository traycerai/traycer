import type { EpicDurabilityPauseReasonV15 } from "@traycer/protocol/host/epic/subscribe";

/**
 * The pause reasons whose remedy is getting the bytes out.
 *
 * Revoked access stops uploads. Cloud deletion can leave never-uploaded
 * edits on this host. Export lets the person recover those local bytes.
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
