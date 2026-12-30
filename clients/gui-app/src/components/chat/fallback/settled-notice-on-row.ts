import { segmentKey } from "@/stores/chats/segment-block-ids";
import type { RoutingSettledNotice } from "@/components/chat/fallback/routing-settled-card";
import type { MessageSegment } from "@/stores/composer/chat-store";

type ProviderNoticeMessageSegment = Extract<
  MessageSegment,
  { kind: "provider_notice" }
>;

/** The settled notice a row's failure absorbs, and the notice's segment id. */
export interface SettledNoticeOnRow {
  readonly id: string;
  readonly notice: RoutingSettledNotice;
}

/**
 * The settled notice on this row, as the card reads it - or `null` when the
 * row absorbs none, or when the id names no receipt-carrying notice here
 * (which the projection rules out, and which then leaves the divider and the
 * plain card exactly as an older host's transcript has them).
 *
 * Only beside an anchor on this row: the settled card IS the anchor's card,
 * and a notice with no card to fold into stays a divider.
 */
export function settledNoticeOnRow(
  segments: ReadonlyArray<MessageSegment>,
  routingSettledNoticeId: string | null,
  manualRungAnchorId: string | null,
): SettledNoticeOnRow | null {
  if (routingSettledNoticeId === null || manualRungAnchorId === null) {
    return null;
  }
  const segment = segments.find(
    (candidate): candidate is ProviderNoticeMessageSegment =>
      candidate.kind === "provider_notice" &&
      segmentKey(candidate) === routingSettledNoticeId,
  );
  if (segment === undefined || segment.receipt === null) return null;
  return {
    id: routingSettledNoticeId,
    notice: {
      title: segment.title,
      message: segment.message,
      details: segment.details,
      receipt: segment.receipt,
    },
  };
}
