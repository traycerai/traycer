import type { CourierActionSize } from "@/components/courier/use-courier-touch-line";
import type { MessageButtonsPosition } from "@/lib/layout/layout-values";
import { SHIPPED_DEFAULT_VALUES } from "@/lib/layout/layout-presets";
import { createContext, use, useCallback, useState } from "react";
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
  return {
    buttonsFit: free >= BUTTONS_REM * remPx,
    dotsInset: Math.max(0, DOTS_REM * remPx - free),
  };
}

/** One answer per conversation, including a side capsule that only fits the dots. */
type ActionPlacement = MessageButtonsPosition | "dots";
export const CourierActionPlacementContext = createContext<ActionPlacement>(
  SHIPPED_DEFAULT_VALUES.messageButtons.position,
);

export function useCourierActionPlacement(): ActionPlacement {
  return use(CourierActionPlacementContext);
}

/** A popup belongs to the placement that opened it. Keep its trigger mounted
 * when the buttons move so a focused key keeps its focus. */
export function useCourierActionPopup(
  size: CourierActionSize,
): readonly [boolean, (next: boolean) => void] {
  const position = useCourierActionPlacement();
  const placement = size === "icon-sm-touch" ? "touch" : position;
  const [openedAt, setOpenedAt] = useState<ActionPlacement | "touch" | null>(
    null,
  );
  if (openedAt !== null && openedAt !== placement) setOpenedAt(null);
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenedAt(next ? placement : null);
    },
    [placement],
  );
  return [openedAt === placement, setOpen];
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
