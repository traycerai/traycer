import type { FramePoint } from "./guest-frames";

/**
 * Main asks a browser guest's preload which embedded page of another process is
 * at a point. Electron's own channel, because Chromium lets the debugger ask
 * the page nothing while the tab's next page loads.
 */
export const GUEST_EMBED_QUESTION_CHANNEL = "traycer:guest:embed:question";
export const GUEST_EMBED_ANSWER_CHANNEL = "traycer:guest:embed:answer";

export interface GuestEmbedQuestion {
  readonly id: string;
  /** In CSS pixels of the visual viewport. */
  readonly x: number;
  readonly y: number;
  /** A page embedded in the tab, of its process, holds one of another. */
  readonly hasNestedEmbed: boolean;
  /** Set to ask where an embedded page found before is, wherever the point is. */
  readonly again: GuestEmbedAgain | null;
}

export interface GuestEmbedAgain {
  /** The question that found it. */
  readonly id: string;
  /** The finger may have scrolled the page, which it then has yet to draw. */
  readonly mayHaveScrolled: boolean;
}

/** An embedded page in the tab's own page, which can draw it turned. */
export interface GuestEmbedPlace {
  /** Its place among the `count` pages embedded directly in the tab's own. */
  readonly index: number;
  readonly count: number;
  /** Where the visual viewport's corner is in it. */
  readonly origin: FramePoint;
  /** How far one CSS pixel to the right in the viewport goes in it. */
  readonly perX: FramePoint;
  /** The same for one down. */
  readonly perY: FramePoint;
  /** How far the tab's own page is pinched in. */
  readonly pageScale: number;
}

export interface GuestEmbedAnswer {
  readonly id: string;
  readonly isEmbed: boolean;
  /** Null when it cannot be told, or once it moved on a page zoomed in. */
  readonly place: GuestEmbedPlace | null;
}
