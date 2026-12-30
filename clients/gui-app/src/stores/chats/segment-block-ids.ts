import type { TranscriptWindow } from "./transcript-window";
import type {
  MessageSegment,
  SegmentSource,
} from "@/stores/composer/chat-store";

/** A protocol id is local to its source record. Only legacy segments lack one. */
export type BlockKey = string & { readonly __blockKey: unique symbol };

export function blockKey(
  sourceMessageId: string | undefined,
  blockId: string,
): BlockKey {
  return (
    sourceMessageId === undefined
      ? blockId
      : JSON.stringify([sourceMessageId, blockId])
  ) as BlockKey;
}

export interface BlockAddress {
  readonly messageId: string;
  readonly blockId: string;
  readonly key: BlockKey;
  readonly target: string;
}

/** Called once while converting a stored block, before any view can
 * recast a tool as a send bubble, worker or other line. */
export function setSegmentSource(
  segment: MessageSegment,
  messageId: string,
): void {
  const blockId = segment.id;
  // A command and its approval may share an id within one record. Capture
  // the kind here, before the views choose how to draw the block.
  const key =
    `part:${JSON.stringify([messageId, segment.kind, blockId])}` as BlockKey;
  let target: string = key;
  if (segment.kind === "tool" && segment.toolName === "image_generation") {
    target = imageCardId(messageId, blockId);
    segment.imageCardId = target;
  }
  segment.sourceMessageId = messageId;
  segment.blockAddresses = [{ messageId, blockId, key, target }];
}

/** Preserve the first block as the action owner, even on a joined line. */
export function segmentSources(
  first: SegmentSource,
  others: readonly SegmentSource[],
): SegmentSource {
  if (first.sourceMessageId === undefined) return {};
  const addresses = first.blockAddresses;
  if (!addresses) return { sourceMessageId: first.sourceMessageId };
  const extra = others.flatMap((other) => other.blockAddresses ?? []);
  return {
    sourceMessageId: first.sourceMessageId,
    blockAddresses: extra.length ? [...addresses, ...extra] : addresses,
  };
}

export function blockTargets(segment: MessageSegment): readonly string[] {
  if (segment.sourceMessageId === undefined) return [segment.id];
  if (!segment.blockAddresses) return [segment.id, localBlockTarget(segment)];
  return segment.blockAddresses.flatMap((a) => [a.blockId, a.target]);
}

export function sourceRecord(segment: SegmentSource): string | undefined {
  return segment.blockAddresses?.[0]?.messageId ?? segment.sourceMessageId;
}

export function sourceId(segment: MessageSegment): string {
  return segment.blockAddresses?.[0]?.blockId ?? segment.id;
}

export function segmentBlockKey(segment: MessageSegment): BlockKey {
  return blockKey(sourceRecord(segment), sourceId(segment));
}

export function segmentKey(segment: MessageSegment): BlockKey {
  return segment.blockAddresses?.[0]?.key ?? segmentBlockKey(segment);
}

/** For in-app navigation. A card can also be the target of a markdown echo. */
export function localBlockTarget(segment: MessageSegment): string {
  const original = segment.blockAddresses?.[0];
  if (original) return original.target;
  if (segment.kind === "tool" && segment.imageCardId)
    return segment.imageCardId;
  return segmentKey(segment);
}

/** Local address for one generated card. Protocol and saved ids stay bare. */
export function imageCardId(messageId: string, blockId: string): string {
  return `image:${blockKey(messageId, blockId)}`;
}

/** Local addresses must never reach durable open state or the host. */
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

/** A target of this drawing itself. Only child targets require opening the card. */
export function segmentHasAddress(
  segment: SegmentBlockNode,
  blockId: string,
): boolean {
  if (segment.id === blockId) return true;
  if (
    "sourceMessageId" in segment &&
    (segmentKey(segment) === blockId ||
      segment.blockAddresses?.some(
        (a) => a.blockId === blockId || a.target === blockId,
      ))
  )
    return true;
  return "imageCardId" in segment && segment.imageCardId === blockId;
}

/** See the module doc: the one nesting-aware block-id test. */
export function segmentContainsBlockId(
  segment: SegmentBlockNode,
  blockId: string,
): boolean {
  if (segmentHasAddress(segment, blockId)) return true;
  return segmentBlockChildren(segment).some((child) =>
    segmentContainsBlockId(child, blockId),
  );
}
