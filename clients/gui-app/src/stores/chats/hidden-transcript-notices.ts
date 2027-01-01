import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { LastFallbackOutcome } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ProviderNoticeDetail,
  ProviderNoticeKind,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { MessageSegment } from "@/stores/composer/chat-store";

// Hosts still write these notices for older clients. Keep rendering,
// elapsed footers, find and announcements in sync so nobody finds or
// hears a row the timeline hides.

/**
 * On chat.subscribe 1.18+ the queue pill can explain a turn error
 * or routing pause. Older lines need this notice because individual
 * rows can have missing or stale notes. Hide while support is unknown
 * to avoid flashing a duplicate. Use negotiated support because
 * resume or drain clears the live reason and would bring back old notices.
 */
export function queuePausedNoticeHidden(
  queuePauseReasonProtocolSupported: boolean | null,
): boolean {
  return queuePauseReasonProtocolSupported !== false;
}

/** The `details` row a routing settlement stamps with its stable code. */
const SETTLEMENT_CODE_LABEL = "Code";

/**
 * The code a traversal settles with when the user refuses it ("Don't switch",
 * "Don't wait"): the host's `fallbackSettlementCode("cancelled_by_user")`.
 */
const USER_REFUSAL_SETTLEMENT_CODE = "FALLBACK_CANCELLED";

/** Match the exact Code label and value across both carriers and replays.
 *  Prose can change and older hosts omit receipts for every settlement. */
function carriesUserRefusalCode(
  details: ReadonlyArray<ProviderNoticeDetail>,
): boolean {
  return details.some(
    (detail) =>
      detail.label === SETTLEMENT_CODE_LABEL &&
      detail.value === USER_REFUSAL_SETTLEMENT_CODE,
  );
}

/** Hide the refusal notice on any host. Keep the failed turn's card and
 *  actions. The notice has no receipt to make it a settled card. */
export function isRoutingCancellationNotice(segment: MessageSegment): boolean {
  return (
    segment.kind === "provider_notice" &&
    segment.noticeKind === "fallback_settled" &&
    carriesUserRefusalCode(segment.details)
  );
}

/** A visible turn-start warning carries no assistant output. */
export function isConnectorCard(segment: MessageSegment): boolean {
  return (
    segment.kind === "provider_notice" && segment.connectorMark !== undefined
  );
}

/** The last-outcome slot mirrors the notice's details. */
export function isRoutingCancellationOutcome(
  outcome: LastFallbackOutcome,
): boolean {
  return outcome.kind === "settled" && carriesUserRefusalCode(outcome.details);
}

/**
 * Whether the transcript draws nothing for `segment` - so it is neither
 * counted by find nor the segment that ends its row for the elapsed footer.
 */
export function transcriptSegmentHidden(
  segment: MessageSegment,
  queuePauseReasonProtocolSupported: boolean | null,
): boolean {
  if (segment.kind === "error") {
    return (
      segment.code === QUEUE_PAUSED_AFTER_ERROR_CODE &&
      queuePausedNoticeHidden(queuePauseReasonProtocolSupported)
    );
  }
  return isRoutingCancellationNotice(segment);
}

/** Filter before grouping so find and rendering agree and hidden anchors
 *  leave no gaps. Keep the array identity for memoized readers when all
 *  segments are visible. */
export function segmentsShownInTranscript(
  segments: ReadonlyArray<MessageSegment>,
  queuePauseReasonProtocolSupported: boolean | null,
): ReadonlyArray<MessageSegment> {
  const hidden = (segment: MessageSegment) =>
    transcriptSegmentHidden(segment, queuePauseReasonProtocolSupported);
  if (!segments.some(hidden)) return segments;
  return segments.filter((segment) => !hidden(segment));
}

// Restart promises shorten after the next turn starts. A move leaves no notice.
const CONTINUATION_PENDING =
  "Stopped when Traycer closed. It continues when Traycer opens again.";
export const CONTINUATION_STARTED = "Stopped when Traycer closed.";

// A failed launch also uses TURN_ENDING_UNRECORDED. Focused copies
// (anchorErrorCopy) replace unrecognized codes with "-" and keep the
// message, so require the exact host promise or its shortened display text.
export function sessionContinuation(
  code: string | null,
  message: string,
): "pending" | "started" | "moved" | null {
  if (
    code === "HOST_SHUTDOWN" &&
    message === "This answer stopped when the chat moved to another computer."
  )
    return "moved";
  if (
    code !== "HOST_SHUTDOWN" &&
    code !== "TURN_ENDING_UNRECORDED" &&
    code !== "-"
  )
    return null;
  if (message === CONTINUATION_PENDING) return "pending";
  return message === CONTINUATION_STARTED ? "started" : null;
}

/** Earlier hosts included a queue control in the persisted notice. Keep the
 * historical reason identical in the transcript and its search results. */
export function visibleErrorMessage(
  code: string | null,
  message: string,
): string {
  return code === QUEUE_PAUSED_AFTER_ERROR_CODE
    ? message.replace(/ Resume the queue to send (?:it|them)\.$/, "")
    : message;
}

/** Find and the collapsed notice must agree. The applied route already
 * appears in the details. Older settlement messages named a retired control. */
export function inlineMessageFor(
  noticeKind: ProviderNoticeKind,
  message: string | null,
): string | null {
  if (noticeKind === "fallback_applied" || !message) return null;
  if (noticeKind !== "fallback_settled") return message;
  switch (message) {
    case "Queued messages are paused - resume the queue to send them on the new settings.":
      return "Queued messages were waiting when you changed settings.";
    case "That message ran on the settings this agent was set to when you sent it, and messages queued behind the failed turn are still paused - resume the queue to send them.":
      return "That message ran on the settings selected when you sent it. Other messages were still waiting.";
    case "Messages queued behind the failed turn are still paused - resume the queue to send them.":
      return "Messages were waiting behind the failed turn.";
    default:
      return message;
  }
}
