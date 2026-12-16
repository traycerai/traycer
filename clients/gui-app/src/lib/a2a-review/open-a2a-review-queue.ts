import {
  useA2aReviewQueueStore,
  type A2aReviewQueueTarget,
} from "@/stores/a2a-review/a2a-review-queue-store";

/**
 * Opens a team environment's review queue, where its current admins approve
 * or reject the screened messages held for them. Callable outside a
 * component: the grouped pending-review notification's activation calls it
 * with `hostId: null`. The queue itself rechecks admin rights with the cloud.
 */
export function openA2aReviewQueue(target: A2aReviewQueueTarget): void {
  useA2aReviewQueueStore.getState().open(target);
}
