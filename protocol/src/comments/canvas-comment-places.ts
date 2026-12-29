import type {
  CanvasBoard,
  CanvasBoardFrame,
  CanvasLayoutSnapshot,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";

type CanvasTarget = Pick<
  CommentThreadWire["data"],
  "noteId" | "board" | "boardX" | "boardY"
>;

/** The board's box on its page, with what a layout leaves out filled in. */
export function boardFrame(
  board: Pick<CanvasBoard, "x" | "y" | "w" | "h">,
): CanvasBoardFrame {
  return {
    x: board.x ?? 0,
    y: board.y ?? 0,
    w: Math.max(80, board.w ?? 1280),
    h: Math.max(60, board.h ?? 800),
  };
}

/**
 * The page a board or note is drawn on: the one it names, or the first page
 * when it names none, or one the canvas no longer has. A merge leaves that when
 * one person removes a page while another moves an item onto it.
 */
export function canvasItemPage(
  pages: readonly { readonly id: string }[],
  item: { readonly page?: string | undefined },
): string {
  const named = pages.find((page) => page.id === item.page);
  return (named ?? pages.at(0))?.id ?? "";
}

/**
 * Where on its page a spot of a board is, or null for a spot the board has not
 * got: a comment outlives the board it is on, and the board can get smaller.
 */
export function boardSpot(
  frame: CanvasBoardFrame | undefined,
  { boardX, boardY }: Pick<CanvasTarget, "boardX" | "boardY">,
): { readonly x: number; readonly y: number } | null {
  if (frame === undefined || boardX === undefined || boardY === undefined)
    return null;
  const { x, y, w, h } = frame;
  return boardX >= 0 && boardX <= w && boardY >= 0 && boardY <= h
    ? { x: x + boardX, y: y + boardY }
    : null;
}

/**
 * Whether the drawn item or the spot of a board that a comment is on is there
 * now. True for a comment that is on neither.
 */
export function isOnCanvas(
  data: CanvasTarget,
  { boards, notes }: Pick<CanvasLayoutSnapshot, "boards" | "notes">,
): boolean {
  const { board, noteId } = data;
  if (noteId !== undefined) return Object.hasOwn(notes, noteId);
  if (board === undefined) return true;
  const frame = Object.hasOwn(boards, board)
    ? boardFrame(boards[board])
    : undefined;
  return boardSpot(frame, data) !== null;
}

/** "boards/sign-in.html" reads as "sign-in" when the agent gave no title. */
export function boardName(path: string): string {
  return (path.split("/").at(-1) ?? path).replace(/\.html?$/i, "");
}

const NOTE_QUOTE_NAMES = {
  sticky: "note",
  title: "text",
  rect: "rectangle",
  oval: "oval",
  line: "line",
  arrow: "arrow",
  pen: "pen stroke",
  image: "image",
} as const;
const NOTE_QUOTE_MAX_LENGTH = 80;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/**
 * What a quote leaves out: half an emoji and other codes that are no character,
 * marks that turn the text around them, and marks that show nothing. Those that
 * join characters into one, as in a family emoji, are not among them.
 */
const NOT_SHOWN =
  /[\p{Cs}\p{Noncharacter_Code_Point}\p{Bidi_Control}\u00AD\u200B\u2060-\u206F\uFFF9-\uFFFB]/gu;
/** What kind of item it is, as a comment on it names it. */
export function noteName(note: Pick<CanvasNote, "type">): string {
  return NOTE_QUOTE_NAMES[note.type ?? "sticky"];
}
/** Joining marks with no character before them to join, which show nothing. */
const JOINS_NOTHING = /(^|[\s\p{Cc}])\p{Default_Ignorable_Code_Point}+/gu;
/** A drawn item as a comment quotes it, the way one quotes an element (`button "Pay now"`). */
export function canvasNoteQuote(
  note: Pick<CanvasNote, "type" | "text">,
): string {
  return quoteOf(noteName(note), note.text ?? "");
}
/** A board as a comment on a spot of it is quoted. */
export function canvasBoardQuote(
  path: string,
  board: Pick<CanvasBoard, "title">,
): string {
  return quoteOf("board", board.title || boardName(path));
}
function quoteOf(name: string, text: string): string {
  const quoted = quotedWords(text);
  return quoted === "" ? name : `${name} "${quoted}"`;
}
/** The start of an item's words as a quote shows them: one line, "" for none. */
export function quotedWords(text: string): string {
  const words = text
    .replace(NOT_SHOWN, "")
    .replace(JOINS_NOTHING, "$1")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  // Cut between graphemes, so an emoji or an accented letter is never split.
  let quoted = "";
  for (const { segment } of GRAPHEMES.segment(words)) {
    // A letter under more marks than a quote has room for hides no other.
    if (segment.length > NOTE_QUOTE_MAX_LENGTH) continue;
    if (quoted.length + segment.length > NOTE_QUOTE_MAX_LENGTH) break;
    quoted += segment;
  }
  return quoted.trimEnd();
}
