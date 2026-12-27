import { createContext, use, useLayoutEffect } from "react";

export const ChatReadyForTypingContext = createContext(true);

// Only the live editor can take input while the first rows settle. A question
// card, a subagent notice or another stand-in can occupy the same slot.
export const FirstComposerContext = createContext<
  ((mounted: boolean) => void) | null
>(null);

type Hold = () => () => void;
export const ChatFirstPaintContext = createContext<Hold | null>(null);

/** Only active initial reads hold the first frame. Errors, disabled reads
 * and background refreshes with data keep the usual controls. */
export function useHoldChatPaint(pending: boolean): void {
  const hold = use(ChatFirstPaintContext);
  useLayoutEffect(() => {
    if (pending) return hold?.();
  }, [hold, pending]);
}
