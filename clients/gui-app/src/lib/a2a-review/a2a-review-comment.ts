import {
  A2A_REVIEW_QUEUE_MAX_COMMENT_UTF8_BYTES,
  type A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

/** Whether the reviewer's comment is over the queue's UTF-8 limit. */
export function isA2aReviewCommentOverLimit(comment: string): boolean {
  return utf8ByteLength(comment) > A2A_REVIEW_QUEUE_MAX_COMMENT_UTF8_BYTES;
}

/** The comment a decision sends: `null` when it is empty or only whitespace. */
export function a2aReviewCommentForRequest(comment: string): string | null {
  return comment.trim().length === 0 ? null : comment;
}

/**
 * How many distinct agents sent the selected messages. A sender is one agent
 * in one Task (`sender.taskId` + `sender.agentId`), so two messages from the
 * same agent count once.
 */
export function a2aReviewSelectedSenderCount(
  selection: ReadonlyArray<string>,
  rows: ReadonlyArray<A2aReviewSummary>,
): number {
  const chosen = new Set(selection);
  const senders = new Set(
    rows
      .filter((row) => chosen.has(row.reviewId))
      .map((row) => JSON.stringify([row.sender.taskId, row.sender.agentId])),
  );
  return senders.size;
}

/** The comment field's label, naming the sending agents it goes to past one. */
export function a2aReviewCommentLabel(senderCount: number): string {
  return senderCount > 1
    ? `Comment to all ${senderCount} sending agents (optional)`
    : "Comment to the sending agent (optional)";
}
