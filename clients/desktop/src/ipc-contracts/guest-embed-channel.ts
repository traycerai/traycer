/**
 * Main asks a browser guest's preload whether a point is on an embedded page of
 * another process. Electron's own channel, because Chromium lets the debugger
 * ask the page nothing while the tab's next page loads.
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
}

export interface GuestEmbedAnswer {
  readonly id: string;
  readonly isEmbed: boolean;
}
