import { toast } from "sonner";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
} from "@/lib/host/host-name";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";

/**
 * The prefix of each action's result notice id: a batch's, and a single
 * write's whose outcome is unknown. Every action gets its own id
 * ({@link nextBatchResultToastId}), so a result finishing in one Task never
 * replaces the result of an action in another.
 */
const OWNER_HOST_BATCH_RESULT_TOAST_ID = "owner-host-batch-result";

let batchResultSequence = 0;

/** A fresh notice id for one action. */
export function nextBatchResultToastId(): string {
  batchResultSequence += 1;
  return `${OWNER_HOST_BATCH_RESULT_TOAST_ID}:${String(batchResultSequence)}`;
}

/**
 * Says a write's answer never came back, so it may or may not have applied,
 * under the caller's `toastId`: the same sentence a lost answer gets.
 */
export function toastHostUnknownOutcome(toastId: string): void {
  toast(HOST_UNKNOWN_OUTCOME_NOTICE, { id: toastId });
}

export function toastIndeterminateHostWrite(): void {
  toastHostUnknownOutcome(nextBatchResultToastId());
}

/** One line per computer: one read may have answered for several saves. */
export function toastSaveNotPickedUp(
  hostLabel: string | null,
  hostId: string,
): void {
  const computer = hostLabelAtSentenceStart(
    hostNameFromLabel(hostLabel, hostId),
  );
  toast.warning(`Saved. ${computer} hasn't picked up the change yet.`, {
    id: `save-not-picked-up:${hostId}`,
  });
}
