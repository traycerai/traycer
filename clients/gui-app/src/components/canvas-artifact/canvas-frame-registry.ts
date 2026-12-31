import { HtmlSource } from "@traycer/html-source";
import type {
  CanvasDrawnItems,
  CanvasTool,
  PlacedBoard,
  PlacedCanvasItems,
} from "./canvas-model";
import type { StackedPin } from "@/lib/comments/stack-comment-pins";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";

export interface CanvasSelectionFrame {
  readonly source: SandboxSource | null;
  readonly retype: {
    readonly id: string;
    readonly generation: number;
    readonly element: CanvasElement;
    readonly sha256: string | null;
    readonly bridge: SandboxBridgeHost;
  } | null;
  readonly bridge: SandboxBridgeHost | null;
  /**
   * Which of the documents `bridge` served answers now, `null` while one loads
   * and once it has stopped working.
   */
  readonly readyDocument: number | null;
  readonly frame: HTMLIFrameElement | null;
  readonly sha256: string | null;
  /**
   * The page's text at a revision the live document adopted in place, known
   * before the host reports the file. Valid only while `sha256` matches and
   * `source` is read under the authority it was derived under
   * (`canvasSourceAuthority`).
   */
  readonly adoptedText: {
    readonly sha256: string;
    readonly text: string;
    readonly authority: number | null;
  } | null;
  readonly page: string | null;
  /** Its page failed to load, or stopped working. */
  readonly crashed: boolean;
  /**
   * The comments whose element the loaded page does not have, as last
   * measured, so no pin can mark their place.
   */
  readonly unplacedComments: readonly string[];
}
const EMPTY_FRAME: CanvasSelectionFrame = {
  source: null,
  retype: null,
  bridge: null,
  readyDocument: null,
  frame: null,
  sha256: null,
  adoptedText: null,
  page: null,
  crashed: false,
  unplacedComments: [],
};

/**
 * A frame's adopted text when it is of `sha256` and the frame's source is read
 * under the authority the text was derived under, else null. Checking retires
 * stale text without clearing it.
 */
export function adoptedTextAt(
  { adoptedText, source }: Pick<CanvasSelectionFrame, "adoptedText" | "source">,
  sha256: string | null,
): string | null {
  return adoptedText !== null &&
    adoptedText.sha256 === sha256 &&
    adoptedText.authority === canvasSourceAuthority(source)
    ? adoptedText.text
    : null;
}

/** The board's adopted text while its revision matches the served `sha256`. */
export function adoptedFrameText(frame: CanvasSelectionFrame): string | null {
  return adoptedTextAt(frame, frame.sha256);
}

export interface CanvasCommentView {
  readonly tool: CanvasTool;
  /**
   * A played document covers the whole surface: a full screen board, or an
   * html page being read.
   */
  readonly play: boolean;
  /**
   * The board being tried out: the full screen board, else the one playing in
   * place on the canvas, or the html page being read. Its pins wait for
   * comment mode, since they would cover it.
   */
  readonly playedBoard: string | null;
  /** The canvas's page on show, `null` for an html artifact. */
  readonly page: string | null;
  readonly commenting: boolean;
  readonly setCommenting: (enabled: boolean) => void;
  /**
   * Whether a board outlines its selected element outside comment mode too, as
   * the select tool has it do on a canvas that can be edited.
   */
  readonly outlinesSelection: boolean;
  readonly order: readonly string[];
  /** `order` also names a board whose file is gone, which is not drawn. */
  readonly drawn: CanvasDrawnItems;
  readonly sourceForBoard: (path: string) => SandboxSource | null;
  readonly revealBoard: (path: string) => boolean;
  /** The page of each item drawn on the canvas, by the item's id. */
  readonly notePages: ReadonlyMap<string, string>;
  /** A page's drawn items where they are now, someone else's drag included. */
  readonly placedOn: (page: string) => PlacedCanvasItems;
  /** Each drawn board by its path, where the canvas's layout has it. */
  readonly placedBoards: ReadonlyMap<string, PlacedBoard>;
  /**
   * Shows a page and centers a pin of the canvas itself on it, once. `board` is
   * the one the pin is on, if any.
   */
  readonly revealCanvasPin: (
    page: string,
    pin: StackedPin,
    board: string | null,
  ) => boolean;
  /** Deselects boards and notes; the editor owns those node flags. */
  readonly clearNodeSelection: () => void;
}

/**
 * A board being tried out keeps its pins for comment mode; every other board
 * shows them whatever the mode, since a pin is the only sign feedback is there.
 * A played document covers the whole surface, so there no other board shows
 * any.
 */
export function boardPinsShown(
  view: CanvasCommentView | null,
  path: string,
): boolean {
  if (view === null) return true;
  if (view.play) return view.commenting && view.playedBoard === path;
  return view.commenting || view.playedBoard !== path;
}

/**
 * Whether the reader has that board in front of them. One of another page can
 * stay loaded, and says nothing of being out of sight.
 */
export function isBoardOnShow(
  { view }: CanvasFrameRegistry,
  path: string,
): boolean {
  if (view === null) return true;
  if (view.play) return view.playedBoard === path;
  // An html artifact places no boards. On a canvas, one without a place is gone.
  if (view.page === null) return true;
  return view.placedBoards.get(path)?.page === view.page;
}

/**
 * Whether an outline on that board's page is drawn here. A board being tried
 * out draws none, nor do the others then: what is selected would take the
 * Escape that stops it.
 */
export function boardOutlineShown(
  registry: CanvasFrameRegistry,
  path: string,
): boolean {
  const { view } = registry;
  return (
    registry.get(path).bridge !== null &&
    isBoardOnShow(registry, path) &&
    (view === null || view.playedBoard === null || view.commenting)
  );
}

/** The mounted frame's immutable source identity and current DOM geometry. */
export class CanvasFrameRegistry {
  private readonly frames = new Map<string, CanvasSelectionFrame>();
  private adoptedTexts: ReadonlyMap<string, string> = new Map();
  private readonly parsedTexts = new Map<string, HtmlSource>();
  private readonly listeners = new Set<() => void>();
  private readonly reloads = new Map<string, Set<() => void>>();
  view: CanvasCommentView | null = null;
  setView(view: CanvasCommentView | null): void {
    this.view = view;
    // Only a view tells which boards there are: `null` comes between any two.
    if (view !== null)
      for (const path of this.parsedTexts.keys())
        if (!view.order.includes(path)) this.parsedTexts.delete(path);
    this.changed();
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly getAdoptedTexts = (): ReadonlyMap<string, string> =>
    this.adoptedTexts;
  /**
   * A board's text for looking elements up in: all who look in one text share
   * one parse of it. Only the last text of each board in the view's order is
   * kept here, so any other parse goes with whoever still holds it.
   */
  parsedText(path: string, text: string): HtmlSource {
    const kept = this.parsedTexts.get(path);
    if (kept?.text === text) return kept;
    const parsed = new HtmlSource(text);
    this.keepParsedText(path, parsed);
    return parsed;
  }
  /** Keeps a parse an edit of the board already made. */
  keepParsedText(path: string, parsed: HtmlSource): void {
    this.parsedTexts.set(path, parsed);
  }
  /** A board can be mounted twice, on the canvas and in full screen. */
  addReload(path: string, reload: () => void): () => void {
    const reloads = this.reloads.get(path) ?? new Set();
    this.reloads.set(path, reloads.add(reload));
    return () => reloads.delete(reload);
  }
  /** Loads the board's page again from its file. */
  reload(path: string): void {
    this.reloads.get(path)?.forEach((reload) => reload());
  }
  get(path: string): CanvasSelectionFrame {
    return this.frames.get(path) ?? EMPTY_FRAME;
  }
  update(path: string, update: Partial<CanvasSelectionFrame>): void {
    const previous = this.get(path);
    const next = { ...previous, ...update };
    // The page can take an edit in, or be reported at it, under an open field.
    if (next.bridge !== previous.bridge || next.frame !== previous.frame)
      next.retype = null;
    this.frames.set(path, next);
    const previousAdopted = adoptedFrameText(previous);
    const nextAdopted = adoptedFrameText(next);
    if (nextAdopted !== previousAdopted) {
      const updated = new Map(this.adoptedTexts);
      if (nextAdopted === null) updated.delete(path);
      else updated.set(path, nextAdopted);
      this.adoptedTexts = updated;
    }
    this.changed();
  }
  setCrashed(path: string, crashed: boolean): void {
    if (this.get(path).crashed !== crashed) this.update(path, { crashed });
  }
  setUnplacedComments(path: string, threadIds: readonly string[]): void {
    const { unplacedComments: previous } = this.get(path);
    if (
      previous.length !== threadIds.length ||
      previous.some((threadId, index) => threadId !== threadIds[index])
    )
      this.update(path, { unplacedComments: threadIds });
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
