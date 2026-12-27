import type {
  EpicCanvasTileRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";

const ISSUED: unique symbol = Symbol("issued by the chat open gate");

/**
 * The chat open gate's leave to put `chat` in the tab of its owner's published
 * copy, as the canvas held that copy when the gate was asked. The canvas store
 * takes nothing else for that, and knows a leave by the object itself: a copy
 * of one is none, and one that was issued cannot be changed.
 */
export interface CopyReplacement {
  readonly [ISSUED]: true;
  readonly copy: PublishedChatTileRef;
  readonly chat: EpicCanvasTileRef;
}

const issued = new WeakSet<CopyReplacement>();

/**
 * For the chat open gate alone, once it has asked whose tabs hold the chat's
 * address. It stands apart from the gate, which imports the canvas store.
 */
export function issueCopyReplacement(
  copy: PublishedChatTileRef,
  chat: EpicCanvasTileRef,
): CopyReplacement {
  const replacement = Object.freeze({
    [ISSUED]: true as const,
    copy,
    chat: Object.freeze({ ...chat }),
  });
  issued.add(replacement);
  return replacement;
}

export function isIssuedCopyReplacement(replacement: CopyReplacement): boolean {
  return issued.has(replacement);
}
