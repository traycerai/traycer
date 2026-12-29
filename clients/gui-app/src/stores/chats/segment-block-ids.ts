import type { TranscriptWindow } from "./transcript-window";
import type { MessageSegment } from "@/stores/composer/chat-store";

/** A list item belongs to a record. Its bare id is still the protocol address. */
export function segmentKey(segment: MessageSegment): string {
  return segment.sourceMessageId === undefined
    ? segment.id
    : `part:${JSON.stringify([segment.sourceMessageId, segment.kind, segment.id])}`;
}

/** For in-app navigation. A card can also be the target of a markdown echo. */
export function localBlockTarget(segment: MessageSegment): string {
  if (segment.kind === "text") return segmentKey(segment);
  if (segment.kind === "tool" && segment.imageCardId)
    return segment.imageCardId;
  return segment.id;
}

/** Local address for one generated card. Protocol and saved ids stay bare. */
export function imageCardId(messageId: string, blockId: string): string {
  return `image:${JSON.stringify([messageId, blockId])}`;
}

/** A local card has no collapsible state or host locator. Keep it out of
 * both even if its row was evicted between the click and the scroll. */
export function isLocalBlockTarget(
  window: (TranscriptWindow & { readonly turns?: unknown }) | null,
  blockId: string,
): boolean {
  return (
    window?.turns !== undefined &&
    (blockId.startsWith('image:["') || blockId.startsWith('part:["'))
  );
}

/**
 * Whether a rendered segment holds a given protocol block id, at any depth.
 *
 * A block id names a protocol block, and the rendered projection nests them: a
 * subagent card owns `children` (themselves nestable), a file-change group owns
 * `files`, and a promoted run owns `segments`. So a navigation target - a
 * cross-tile jump, a comm-graph event, a notification - can name an id that
 * belongs to a segment several levels inside the turn.
 *
 * One definition, because two readers resolve the same id and must agree:
 * `messageIdForBlock` decides which MESSAGE holds the block, and
 * `assistantTurnPartIndexOfSegment` decides which PART of that message's row
 * draws it. A shallower rule in either one sends a jump to a row that does not
 * hold the block it named.
 */
export type SegmentBlockNode =
  | MessageSegment
  | {
      readonly id: string;
      readonly children: ReadonlyArray<SegmentBlockNode>;
    }
  | {
      readonly id: string;
      readonly files: ReadonlyArray<SegmentBlockNode>;
    }
  | {
      readonly id: string;
      readonly segments: ReadonlyArray<SegmentBlockNode>;
    }
  | {
      readonly id: string;
      readonly group: {
        readonly segments: ReadonlyArray<SegmentBlockNode>;
      };
    };

/** The nested nodes one segment owns, whatever shape it nests them in. */
export function segmentBlockChildren(
  segment: SegmentBlockNode,
): ReadonlyArray<SegmentBlockNode> {
  if ("children" in segment) return segment.children;
  if ("files" in segment) return segment.files;
  if ("segments" in segment) return segment.segments;
  if ("group" in segment) return segment.group.segments;
  return [];
}

/** See the module doc: the one nesting-aware block-id test. */
export function segmentContainsBlockId(
  segment: SegmentBlockNode,
  blockId: string,
): boolean {
  if (segment.id === blockId) return true;
  if ("sourceMessageId" in segment && segmentKey(segment) === blockId)
    return true;
  if ("imageCardId" in segment && segment.imageCardId === blockId) return true;
  return segmentBlockChildren(segment).some((child) =>
    segmentContainsBlockId(child, blockId),
  );
}
