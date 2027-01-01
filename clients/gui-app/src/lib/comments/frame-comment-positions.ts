import {
  commentAnchorStatus,
  locateElement,
  locatePassage,
  type HtmlSource,
  type LocatedPassage,
} from "@traycer/html-source";
import { boardSpot } from "@traycer/protocol/comments/canvas-comment-places";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { PlacedBoard } from "@/components/canvas-artifact/canvas-model";
import type { ReportedAnchors } from "./comment-filter-utils";

export interface FrameCommentDocument {
  readonly path: string;
  /** Of the file, or of the one before while `reading`. */
  readonly source: HtmlSource | null;
  /** Whether the file is being read, with no text of it yet. */
  readonly reading: boolean;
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
): "present" | "missing" | "unavailable" {
  if (source.tooLarge) return "unavailable";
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
/** More than a board's file has characters, so boards stay apart in the list. */
const BOARD_STEP = 10_000_000;
export function deriveFrameCommentPositions(
  threads: readonly CommentThreadWire[],
  boards: readonly FrameCommentDocument[],
  noteIds: Pick<ReadonlySet<string>, "has">,
  placedBoards: ReadonlyMap<string, PlacedBoard>,
): ReportedAnchors {
  const positions = new Map<string, number>();
  const unread = new Set<string>();
  const byPath = new Map(
    boards.map((board, index) => [board.path, { board, index }]),
  );
  for (const thread of threads) {
    const { anchorKind, artboard, board: spotBoard } = thread.data;
    if (
      anchorKind === "canvas-point" ||
      (anchorKind === "artifact" && artboard === undefined)
    ) {
      const index = spotBoard === undefined ? 0 : byPath.get(spotBoard)?.index;
      if (index !== undefined && isOnCanvas(thread, noteIds, placedBoards))
        positions.set(thread.threadId, index * BOARD_STEP);
      continue;
    }
    const entry = artboard === undefined ? undefined : byPath.get(artboard);
    if (entry === undefined) continue;
    const { board, index } = entry;
    if (board.reading || board.source?.tooLarge === true)
      unread.add(thread.threadId);
    const start =
      board.source === null ? null : commentedPlace(board.source, thread);
    if (start !== null)
      positions.set(thread.threadId, index * BOARD_STEP + start);
  }
  return { positions, unread };
}

/** Whether what a comment on the canvas itself is on, if anything, is still there. */
function isOnCanvas(
  { data }: CommentThreadWire,
  noteIds: Pick<ReadonlySet<string>, "has">,
  placedBoards: ReadonlyMap<string, PlacedBoard>,
): boolean {
  if (data.board !== undefined)
    return boardSpot(placedBoards.get(data.board)?.frame, data) !== null;
  return data.noteId === undefined || noteIds.has(data.noteId);
}

/** Where the element with the comment's anchor starts, or the quoted text. */
function commentedPlace(
  source: HtmlSource,
  thread: CommentThreadWire,
): number | null {
  const { anchorKind, elementId } = thread.data;
  if (anchorKind === "artifact")
    return locateQuote(source, thread)?.offset ?? null;
  if (
    elementId === undefined ||
    frameCommentStatus(source, thread) !== "present"
  )
    return null;
  const located = locateElement(source, { kind: "tid", tid: elementId });
  return located.ok ? (located.element.startTag?.start ?? null) : null;
}
