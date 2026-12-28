import {
  commentAnchorStatus,
  locateElement,
  locatePassage,
  type HtmlSource,
  type LocatedPassage,
} from "@traycer/html-source";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { AnchorPositionMap } from "./comment-filter-utils";

export interface FrameCommentDocument {
  readonly path: string;
  readonly source: HtmlSource | null;
}
/**
 * Where the text is that a reader of the shared page quoted. Null for a comment
 * that names no place, and for a page that has no such text or has it twice.
 */
export function locateQuote(
  source: HtmlSource,
  { data }: CommentThreadWire,
): LocatedPassage | null {
  const { anchorKind, quotedText, before, after } = data;
  return anchorKind !== "artifact" ||
    quotedText === undefined ||
    before === undefined ||
    after === undefined
    ? null
    : locatePassage(source, { quote: quotedText, before, after });
}
export function frameCommentStatus(
  source: HtmlSource,
  thread: CommentThreadWire,
): "present" | "missing" {
  const data = thread.data;
  if (data.anchorKind === "artifact")
    return locateQuote(source, thread) === null ? "missing" : "present";
  if (data.elementId === undefined) return "missing";
  if (data.anchorKind === "element")
    return commentAnchorStatus(source, {
      kind: "element",
      elementId: data.elementId,
    });
  if (data.anchorKind === "text")
    return commentAnchorStatus(source, {
      kind: "text",
      elementId: data.elementId,
      quotedText: data.quotedText ?? "",
    });
  return "missing";
}
export function deriveFrameCommentPositions(
  threads: readonly CommentThreadWire[],
  boards: readonly FrameCommentDocument[],
  noteIds: Pick<ReadonlySet<string>, "has">,
): AnchorPositionMap {
  const positions = new Map<string, number>();
  const byPath = new Map(
    boards.map((board, index) => [board.path, { board, index }]),
  );
  for (const thread of threads) {
    const { anchorKind, artboard } = thread.data;
    if (
      anchorKind === "canvas-point" ||
      (anchorKind === "artifact" && artboard === undefined)
    ) {
      // A comment on a drawn item loses its place once the item is deleted.
      const { noteId } = thread.data;
      if (noteId === undefined || noteIds.has(noteId))
        positions.set(thread.threadId, 0);
      continue;
    }
    const entry = artboard === undefined ? undefined : byPath.get(artboard);
    if (entry === undefined) continue;
    const { board, index } = entry;
    const start =
      board.source === null ? null : commentedTagStart(board.source, thread);
    if (start !== null)
      positions.set(thread.threadId, index * 10_000_000 + start);
  }
  return { positions };
}

/** Where the start tag of the element with the comment's anchor is. */
function commentedTagStart(
  source: HtmlSource,
  thread: CommentThreadWire,
): number | null {
  const { anchorKind, elementId } = thread.data;
  if (anchorKind === "artifact")
    return locateQuote(source, thread)?.element.startTag?.start ?? null;
  if (
    elementId === undefined ||
    frameCommentStatus(source, thread) !== "present"
  )
    return null;
  const located = locateElement(source, { kind: "tid", tid: elementId });
  return located.ok ? (located.element.startTag?.start ?? null) : null;
}
