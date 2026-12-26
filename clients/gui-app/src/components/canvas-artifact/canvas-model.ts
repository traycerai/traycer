import type {
  CanvasBoard,
  CanvasBoardFrame,
  CanvasLayoutSnapshot,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";

import type { SandboxArtifactBridge } from "@traycer-clients/shared/platform/sandbox-artifacts";
import { artifactMountsShareSite } from "@/lib/sandbox/artifact-serving/artifact-address";

const LIVE_BOARD_BYTES_PER_SLOT = 40 * 1024;
/**
 * How many board frames a canvas keeps live, in slots of
 * {@link LIVE_BOARD_BYTES_PER_SLOT}.
 *
 * Where the shell serves the canvas from one site (the desktop), its boards
 * share one renderer process apart from the app's, so a light board costs a
 * few MB rather than a process of its own: measured in one process, 24
 * screenshot boards took 68 MB and 24 DOM mockups 250 MB. 48 slots keep a
 * dense page near 500 MB, and most pages never unload a board, which loses
 * the state it had.
 *
 * Every other shell holds the boards in the app's own content process. A
 * browser on a computer keeps 24 there.
 *
 * A phone or tablet ends that process when it grows too large, and the app
 * reloads: an iPhone 13 did so on a pinch over 24 live mockups. A phone shows
 * two or three boards at a time, so 8 covers the screen and a ring around it;
 * a tablet shows more and keeps 12.
 */
export function liveBoardSlotBudget(
  bridge: Pick<SandboxArtifactBridge, "artifactOrigin"> | null,
  artifactId: string,
  device: CanvasDevice,
): number {
  if (bridge !== null && artifactMountsShareSite(bridge, artifactId)) return 48;
  if (device === "phone") return 8;
  return device === "tablet" ? 12 : 24;
}
/** The hardware a canvas is drawn on, as far as its memory to spare goes. */
export type CanvasDevice = "phone" | "tablet" | "computer";
// The narrowest tablet's short side is 600 CSS pixels and up; no phone's is.
const TABLET_SHORT_SIDE = 600;
/**
 * Touch-first hardware is a phone or a tablet whichever app or browser it
 * runs, and the screen tells the two apart: its short side does not change
 * with the window or with rotation.
 */
export function canvasDevice(
  coarsePointer: boolean,
  screen: { readonly width: number; readonly height: number },
): CanvasDevice {
  if (!coarsePointer) return "computer";
  return Math.min(screen.width, screen.height) < TABLET_SHORT_SIDE
    ? "phone"
    : "tablet";
}
export const BOARD_HEADER_HEIGHT = 36;
export type CanvasTool =
  | "select"
  | "hand"
  | "comment"
  | "sticky"
  | "rect"
  | "oval"
  | "line"
  | "arrow"
  | "pen"
  | "title";
export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}
export interface CanvasPageItems {
  readonly boards: readonly [string, CanvasBoard][];
  readonly notes: readonly [string, CanvasNote][];
}
const TOOL_KEYS: Readonly<Record<string, CanvasTool>> = {
  v: "select",
  h: "hand",
  c: "comment",
  n: "sticky",
  r: "rect",
  o: "oval",
  l: "line",
  a: "arrow",
  p: "pen",
  t: "title",
  escape: "select",
};
export function canvasToolForKey(key: string): CanvasTool | null {
  return Object.hasOwn(TOOL_KEYS, key.toLowerCase())
    ? TOOL_KEYS[key.toLowerCase()]
    : null;
}
export function boardFrame(board: CanvasBoard): CanvasBoardFrame {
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
  pages: CanvasLayoutSnapshot["pages"],
  item: CanvasBoard | CanvasNote,
): string {
  const named = pages.find((page) => page.id === item.page);
  return (named ?? pages.at(0))?.id ?? "";
}

/**
 * `files` holds the committed manifest's paths. `canvas.json` can name a
 * board whose file was never committed, and such a board is left off the
 * page rather than drawn as a frame with nothing to load; its place in the
 * layout is kept. `null`, before any manifest is known, keeps every board.
 */
export function canvasPageItems(
  snapshot: CanvasLayoutSnapshot,
  page: string,
  files: ReadonlySet<string> | null,
): CanvasPageItems {
  const onPage = (item: CanvasBoard | CanvasNote): boolean =>
    canvasItemPage(snapshot.pages, item) === page;
  return {
    boards: snapshot.order.flatMap((path) => {
      const board = snapshot.boards[path];
      return Object.hasOwn(snapshot.boards, path) &&
        onPage(board) &&
        (files === null || files.has(path))
        ? [[path, board] as [string, CanvasBoard]]
        : [];
    }),
    notes: Object.entries(snapshot.notes).filter(([, note]) => onPage(note)),
  };
}
/** The pages a canvas has, and the boards drawn on any of them. */
export interface CanvasDrawnItems {
  readonly pages: readonly string[];
  readonly boards: readonly string[];
}
/** `files` is as in {@link canvasPageItems}. */
export function canvasDrawnItems(
  snapshot: CanvasLayoutSnapshot,
  files: ReadonlySet<string> | null,
): CanvasDrawnItems {
  // A layout that lists no pages is drawn as one, without an id.
  const pages =
    snapshot.pages.length === 0 ? [""] : snapshot.pages.map(({ id }) => id);
  return {
    pages,
    boards: pages.flatMap((page) =>
      canvasPageItems(snapshot, page, files).boards.map(([path]) => path),
    ),
  };
}
/** The boards fullscreen steps through: the reading order, pages included. */
export function fullscreenBoardSequence(
  snapshot: CanvasLayoutSnapshot,
): readonly string[] {
  return snapshot.order.filter((path) => Object.hasOwn(snapshot.boards, path));
}
/** The board one step before or after `path` in the reading order. */
export function adjacentFullscreenBoard(
  snapshot: CanvasLayoutSnapshot,
  path: string,
  direction: -1 | 1,
): string | null {
  const sequence = fullscreenBoardSequence(snapshot);
  const index = sequence.indexOf(path);
  return index < 0 ? null : (sequence[index + direction] ?? null);
}
/** Insertion order is also the mount order, so visible boards load first. */
export function selectLiveBoards({
  boards,
  pageBoards,
  byteLengths,
  viewport,
  fullscreenBoard,
  playingBoard,
  recentBoards,
  slotBudget,
}: {
  readonly boards: Readonly<Record<string, CanvasBoard>>;
  readonly pageBoards: readonly string[];
  readonly byteLengths: Readonly<Record<string, number>> | null;
  readonly viewport: CanvasBoardFrame;
  readonly fullscreenBoard: string | null;
  readonly playingBoard: string | null;
  readonly recentBoards: readonly string[];
  readonly slotBudget: number;
}): ReadonlySet<string> {
  const live = new Set<string>();
  if (slotBudget <= 0) return live;
  const available = (path: string): boolean =>
    Object.hasOwn(boards, path) &&
    (byteLengths === null || Object.hasOwn(byteLengths, path));
  const nearest = pageBoards
    .filter(available)
    .map((path, order) => {
      const frame = boardFrame(boards[path]);
      return {
        path,
        order,
        visible:
          frame.x < viewport.x + viewport.w &&
          frame.x + frame.w > viewport.x &&
          frame.y < viewport.y + viewport.h &&
          frame.y + frame.h > viewport.y,
        distance:
          (frame.x + frame.w / 2 - viewport.x - viewport.w / 2) ** 2 +
          (frame.y + frame.h / 2 - viewport.y - viewport.h / 2) ** 2,
      };
    })
    .sort((a, b) => a.distance - b.distance || a.order - b.order);
  const candidates = new Set([
    ...(fullscreenBoard === null ? [] : [fullscreenBoard]),
    ...(playingBoard === null ? [] : [playingBoard]),
    ...nearest.filter((board) => board.visible).map((board) => board.path),
    ...recentBoards,
    ...nearest.map((board) => board.path),
  ]);
  let used = 0;
  for (const path of candidates) {
    if (!available(path)) continue;
    const weight =
      1 + Math.floor((byteLengths?.[path] ?? 0) / LIVE_BOARD_BYTES_PER_SLOT);
    // Even an unusually large board must be viewable when it has priority.
    if (live.size > 0 && used + weight > slotBudget) continue;
    live.add(path);
    used += weight;
  }
  return live;
}
export interface CursorThrottle<T> {
  readonly push: (value: T) => void;
  readonly cancel: () => void;
}
/** Leading + trailing; leaving cancels the queued position before clearing awareness. */
export function createCursorThrottle<T>(
  publish: (value: T) => void,
): CursorThrottle<T> {
  let last = -Infinity;
  let timer: number | null = null;
  let pending: { value: T } | null = null;
  const interval = 1000 / 30;
  const flush = (): void => {
    timer = null;
    if (pending === null) return;
    const { value } = pending;
    pending = null;
    last = Date.now();
    publish(value);
  };
  return {
    push(value) {
      pending = { value };
      const remaining = interval - (Date.now() - last);
      if (remaining <= 0) {
        if (timer !== null) window.clearTimeout(timer);
        flush();
      } else if (timer === null) timer = window.setTimeout(flush, remaining);
    },
    cancel() {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      pending = null;
      last = -Infinity;
    },
  };
}
export function isCanvasTextInput(
  target: EventTarget | null,
  surface: HTMLElement,
): boolean {
  if (!(target instanceof Element)) return false;
  // React portals bubble through the surface, but their controls own focus.
  if (!surface.contains(target)) return true;
  const control = target.closest(
    "input,textarea,select,[contenteditable=true],[role=textbox],[role=menu],[role=dialog],[data-canvas-note-controls]",
  );
  // A settings dialog containing the whole canvas is not a canvas input.
  return control !== null && surface.contains(control);
}
export function noteDimensions(note: CanvasNote): {
  width: number;
  height: number;
} {
  if (note.type === "line" || note.type === "arrow")
    return {
      width: Math.max(
        12,
        Math.abs((note.x2 ?? (note.x ?? 0) + (note.w ?? 200)) - (note.x ?? 0)),
      ),
      height: Math.max(
        12,
        Math.abs((note.y2 ?? (note.y ?? 0) + (note.h ?? 160)) - (note.y ?? 0)),
      ),
    };
  return {
    width: Math.max(
      12,
      note.w ?? note.maxW ?? (note.type === "title" ? 320 : 200),
    ),
    height: Math.max(12, note.h ?? (note.type === "title" ? 64 : 160)),
  };
}

export function notePosition(note: CanvasNote): CanvasPoint {
  return {
    x: Math.min(note.x ?? 0, note.x2 ?? note.x ?? 0),
    y: Math.min(note.y ?? 0, note.y2 ?? note.y ?? 0),
  };
}

export function noteFrame(note: CanvasNote): CanvasBoardFrame {
  const { width, height } = noteDimensions(note);
  return { ...notePosition(note), w: width, h: height };
}

/**
 * A mark that is ink alone: an outline, a line or a pen stroke. Only its ink
 * takes the pointer, so what it is drawn around stays in reach.
 */
export function isInkNote(note: CanvasNote): boolean {
  return (
    note.type === "rect" ||
    note.type === "oval" ||
    note.type === "line" ||
    note.type === "arrow" ||
    note.type === "pen"
  );
}
/**
 * The colour a note shows: its own, or else the ink of a mark or a Text and
 * the fill of a Note, which is also what a note of no type is.
 */
export function shownNoteColor(note: CanvasNote): string {
  if (note.color !== undefined) return note.color;
  return isInkNote(note) || note.type === "title"
    ? "var(--foreground)"
    : "var(--card)";
}
/** The one line a Text shows, a line break in it as a space. */
export function titleLine(text: string | undefined): string {
  return (text ?? "").replace(/\s*\n\s*/g, " ");
}
/** What stands in for the words of an empty Text or Note. */
export const NO_WORDS = "Type something";
/** How large a Text's words are, unless it sets a size. */
export const TITLE_FONT_SIZE = 30;
/** A drawn item where the canvas shows it, a move or resize under way included. */
export interface PlacedNote {
  readonly note: CanvasNote;
  readonly frame: CanvasBoardFrame;
}
/** The drawn item a comment is on: its key under `notes`, and how it is quoted. */
export interface CommentedNote {
  readonly noteId: string;
  readonly quote: string;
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
export function noteName(note: CanvasNote): string {
  return NOTE_QUOTE_NAMES[note.type ?? "sticky"];
}
/** Joining marks with no character before them to join, which show nothing. */
const JOINS_NOTHING = /(^|[\s\p{Cc}])\p{Default_Ignorable_Code_Point}+/gu;
/** A drawn item as a comment quotes it, the way one quotes an element (`button "Pay now"`). */
export function canvasNoteQuote(note: CanvasNote): string {
  const name = noteName(note);
  const words = (note.text ?? "")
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
  quoted = quoted.trimEnd();
  return quoted === "" ? name : `${name} "${quoted}"`;
}
/** "boards/sign-in.html" reads as "sign-in" when the agent gave no title. */
export function boardName(path: string): string {
  return (path.split("/").at(-1) ?? path).replace(/\.html?$/i, "");
}
