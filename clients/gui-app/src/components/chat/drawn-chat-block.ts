import {
  localBlockTarget,
  segmentKey,
  sourceId,
} from "@/stores/chats/segment-block-ids";
import {
  courierFailuresOf,
  rowsFoldedIntoFailure,
} from "@/components/courier/courier-failures";
import { courierIncidentsOf } from "@/components/courier/courier-incidents";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import type { ChatMessage } from "@/stores/composer/chat-store";

interface NamedBlock {
  readonly messageId: string;
  readonly blockId: string | null;
}

/**
 * Where the list draws what a navigation names: the skills line that took a
 * block's change in, which can stand in an earlier message's row, the card
 * that holds an incident among others, the failure that stands for later ones
 * too, and the named place for all else.
 */
export function drawnChatBlock(
  messages: ReadonlyArray<ChatMessage>,
  named: NamedBlock,
): NamedBlock {
  for (const message of messages) {
    const { id, segments } = message;
    if (courierIncidentsOf(message)?.messageIds.has(named.messageId) === true)
      return { messageId: id, blockId: null };
    if (
      named.blockId !== null &&
      segments.some((segment) =>
        segment.blockAddresses?.some(
          (address) => address.target === named.blockId,
        ),
      )
    )
      return { messageId: id, blockId: named.blockId };
    const line = segments.find((segment) =>
      courierSkillChangesOf(segment)?.some(
        ({ blockId }) => blockId === named.blockId,
      ),
    );
    if (line !== undefined) return { messageId: id, blockId: line.id };
    const failure = failureHolding(message, named);
    if (failure !== null) return { messageId: id, blockId: failure };
  }
  return named;
}

/** The error of `message` that stands for the named one, or `null`. */
function failureHolding(
  message: ChatMessage,
  { messageId, blockId }: NamedBlock,
): string | null {
  const folded = rowsFoldedIntoFailure(message);
  if (folded.length === 0) return null;
  const drawn = message.segments.find(
    (segment) =>
      segment.kind === "error" && courierFailuresOf(segment) !== null,
  );
  if (drawn?.kind !== "error") return null;
  // An unqualified host jump still names the original row. Limit bare
  // matches to that row so an earlier run cannot take a repeated id.
  const named = folded.find((row) => row.id === messageId);
  if (
    named &&
    (blockId === null ||
      named.segments.some(
        (part) =>
          sourceId(part) === blockId &&
          (segmentKey(part) === named.manualRungAnchorId ||
            segmentKey(part) === named.routingSettledNoticeId),
      ))
  )
    return localBlockTarget(drawn);
  const holds = courierFailuresOf(drawn)?.some(
    ({ error, settled }) =>
      localBlockTarget(error) === blockId || settled?.id === blockId,
  );
  return holds === true ? localBlockTarget(drawn) : null;
}
