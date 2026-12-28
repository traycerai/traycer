import { createContext, use } from "react";
import {
  CHAT_TURN_MINIMAP_EDGE_INSET_REM,
  CHAT_TURN_MINIMAP_HIT_STRIP_MAX_WIDTH,
} from "@/components/chat/chat-turn-minimap-logic";

/**
 * The widths a message's actions take at its right, in the app's rem: the gap
 * to the message (`ml-1.5`), and the capsule's 0.25rem shell around 1.5rem
 * keys 0.125rem apart (`courier-bubble-actions.tsx`): five keys at most, or
 * the three dots alone.
 */
const GAP_REM = 0.375;
const BUTTONS_REM = GAP_REM + 0.5 + 5 * 1.5 + 4 * 0.125;
const DOTS_REM = GAP_REM + 0.5 + 1.5;

/**
 * What a conversation has at the right of its messages: whether the buttons
 * fit there, and how much further in than the reading column's edge what
 * reaches that edge must end for the three dots to fit instead, in px.
 *
 * It rests on the pane, the reading width, the text size and the turn marks
 * alone, never on what is drawn for it, so one width has one answer and a pane
 * being resized goes from the one to the other once.
 */
export function courierActionRoom(input: {
  readonly remPx: number;
  /** The transcript's width, and the list's in it without its scroll bar. */
  readonly transcriptWidth: number;
  readonly listWidth: number;
  /** Where the reading column's content ends, from the transcript's left. */
  readonly columnRight: number;
  /** Whether the turn marks draw at the right (`ChatTurnMinimap`). */
  readonly marksAtRight: boolean;
}): { readonly buttonsFit: boolean; readonly dotsInset: number } {
  const { remPx, transcriptWidth, listWidth, columnRight } = input;
  const gutter = listWidth - columnRight;
  // The strip the marks take the pointer in ends a fixed inset from the
  // transcript's edge, over the scroll bar, and fills the gutter to its most.
  const marksInset = CHAT_TURN_MINIMAP_EDGE_INSET_REM * remPx;
  const marksWidth = Math.min(
    CHAT_TURN_MINIMAP_HIT_STRIP_MAX_WIDTH,
    gutter - marksInset,
  );
  const free = input.marksAtRight
    ? transcriptWidth - marksInset - marksWidth - columnRight
    : gutter;
  const buttonsFit = free >= BUTTONS_REM * remPx;
  return {
    buttonsFit,
    dotsInset: buttonsFit ? 0 : Math.max(0, DOTS_REM * remPx - free),
  };
}

/**
 * Whether the conversation has room for the buttons at the right of its
 * messages (`CourierActionRoom`), one answer for all of them; without it each
 * message has the three dots there.
 */
export const CourierButtonsFitContext = createContext(true);

export function useCourierButtonsFit(): boolean {
  return use(CourierButtonsFitContext);
}

/**
 * Inside the menu behind the three dots, where an action draws itself as a row
 * of it: runs what a row does once the menu has closed and the dots have the
 * focus again. `null` elsewhere.
 */
export const CourierDotsMenuContext = createContext<
  ((act: () => void) => void) | null
>(null);

export function useCourierDotsMenu(): ((act: () => void) => void) | null {
  return use(CourierDotsMenuContext);
}
