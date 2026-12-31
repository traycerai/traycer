import { segmentKey } from "@/stores/chats/segment-block-ids";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { MessageSegment } from "@/stores/composer/chat-store";

/**
 * Choose at most one error for the turn's manual recovery actions.
 *
 * ## The problem this exists to solve
 *
 * A provider extension can report an error before the terminal failure.
 * Both share a turn ID with any queue-pause notice, but Retry acts on
 * the failed prompt and cannot resume the queue.
 *
 * ## The predicate, and why each clause is load-bearing
 *
 * Skip queue notices by code. They follow the failure and have separate
 * controls. Prefer the last typed failure because it describes the terminal
 * attempt after any extension errors and drives the host's recovery checks.
 * Otherwise use the last eligible error. The host can synthesize a failure
 * for lastFailedAttempt even when no stored block carries one. Return null
 * if no eligible error remains.
 *
 * ## Why this runs over the whole turn, in the store
 *
 * Steers split the turn into rows. Selecting per row could duplicate the
 * actions. After completion and run-state processing, withManualRungAnchor
 * rebuilds the ordered segments via assistantTurnSegments and stamps
 * manualRungAnchorId on the matching row. Run this last so another pass
 * cannot discard the stamp. Stable row comparison must include it.
 *
 * ## What moving it cost, and why the cost is nil
 *
 * buildChatActivityTimeline renders eligible errors as standalone items.
 * The renderer matches segmentKey against manualRungAnchorId. If a future
 * rule drops or groups an eligible error, the anchor may never mount and
 * the entire turn could lose its recovery controls.
 */
export function manualRungAnchorSegmentId(
  segments: ReadonlyArray<MessageSegment>,
): string | null {
  let lastWithFailure: string | null = null;
  let lastCandidate: string | null = null;
  for (const segment of segments) {
    if (segment.kind !== "error") continue;
    if (segment.code === QUEUE_PAUSED_AFTER_ERROR_CODE) continue;
    lastCandidate = segmentKey(segment);
    if (segment.failure !== null) lastWithFailure = lastCandidate;
  }
  return lastWithFailure ?? lastCandidate;
}
