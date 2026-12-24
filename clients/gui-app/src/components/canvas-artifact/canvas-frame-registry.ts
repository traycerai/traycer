import type { CanvasTool } from "./canvas-model";
import type { CanvasBox, CanvasElement } from "@/lib/sandbox/canvas-bridge";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { SandboxBridgeHost, SandboxSize } from "@/lib/sandbox/bridge-host";

/** A change the person made by dragging, which the board does not show yet. */
export interface CanvasSavingChange {
  readonly id: string;
  /** The element's new box, or the line at its new place. */
  readonly shape: "box" | "line";
  readonly box: CanvasBox;
  /** It was sent and no answer came, so it may or may not be in the file. */
  readonly unanswered: boolean;
}

export interface CanvasSelectionFrame {
  readonly source: SandboxSource | null;
  readonly retype: {
    readonly id: string;
    readonly generation: number;
    readonly element: CanvasElement;
    readonly sha256: string | null;
    readonly bridge: SandboxBridgeHost;
  } | null;
  readonly saving: CanvasSavingChange | null;
  readonly bridge: SandboxBridgeHost | null;
  readonly frame: HTMLIFrameElement | null;
  readonly sha256: string | null;
  /** Whether the person sees the page of `sha256`, not the one before it. */
  readonly shown: boolean;
  /**
   * The page's text at a revision the live document adopted in place, known
   * before the host reports the file. Valid only while `sha256` matches.
   */
  readonly adoptedText: {
    readonly sha256: string;
    readonly text: string;
  } | null;
  readonly page: string | null;
  readonly size: SandboxSize | null;
}
const EMPTY_FRAME: CanvasSelectionFrame = {
  source: null,
  retype: null,
  saving: null,
  bridge: null,
  frame: null,
  sha256: null,
  shown: false,
  adoptedText: null,
  page: null,
  size: null,
};

/**
 * The board's adopted text while its revision matches the served `sha256`,
 * else null. Checking against `sha256` retires stale text without clearing it.
 */
export function adoptedFrameText(frame: CanvasSelectionFrame): string | null {
  return frame.adoptedText !== null && frame.adoptedText.sha256 === frame.sha256
    ? frame.adoptedText.text
    : null;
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
  readonly commenting: boolean;
  readonly setCommenting: (enabled: boolean) => void;
  readonly order: readonly string[];
  readonly sourceForBoard: (path: string) => SandboxSource | null;
  readonly revealBoard: (path: string) => boolean;
  /** Shows a canvas-point pin's page and centers its spot, once. */
  readonly revealCanvasPoint: (page: string, x: number, y: number) => boolean;
  /** Deselects boards and notes; the editor owns those node flags. */
  readonly clearNodeSelection: () => void;
}

/** The mounted frame's immutable source identity and current DOM geometry. */
export class CanvasFrameRegistry {
  private readonly frames = new Map<string, CanvasSelectionFrame>();
  private adoptedTexts: ReadonlyMap<string, string> = new Map();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  boardPath: string | null = null;
  view: CanvasCommentView | null = null;
  setView(view: CanvasCommentView | null): void {
    this.view = view;
    this.changed();
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly getSnapshot = (): number => this.version;
  readonly getAdoptedTexts = (): ReadonlyMap<string, string> =>
    this.adoptedTexts;
  get(path: string): CanvasSelectionFrame {
    return this.frames.get(path) ?? EMPTY_FRAME;
  }
  update(path: string, update: Partial<CanvasSelectionFrame>): void {
    const previous = this.get(path);
    const next = { ...previous, ...update };
    if (
      next.bridge !== previous.bridge ||
      next.frame !== previous.frame ||
      next.source !== previous.source ||
      next.sha256 !== previous.sha256
    )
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
  /** Ends the change `id`, unless a newer one took its place. */
  clearSaving(path: string, id: string): void {
    if (this.get(path).saving?.id === id) this.update(path, { saving: null });
  }
  selectBoard(path: string | null): void {
    this.boardPath = path;
    this.changed();
  }
  private changed(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}
