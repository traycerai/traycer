import { createContext, use, useEffect } from "react";

/**
 * Which collapsible open-store a scroll target lives in, so landing on the card
 * also expands it. `subagent` → the promoted/subagent card; `tool` → a
 * tool_call / command / Monitor card; `plan` → the inline plan card (no store).
 */
export type ChatScrollCardKind = "subagent" | "tool" | "plan";

/**
 * Scrolls the chat transcript to the card that owns `blockId` and expands it.
 * Canvas-owned: the chat package only declares the intent; the tile renderer
 * resolves the owning message and drives the transcript list (LegendList) +
 * the open-stores. Mirrors the background-panel row → card jump so both
 * navigations behave identically.
 */
export type ScrollToChatBlock = (
  blockId: string,
  card: ChatScrollCardKind,
) => void;

export const ChatScrollToBlockContext = createContext<ScrollToChatBlock | null>(
  null,
);

/**
 * Returns the scroll-to-card handler, or `null` when there is no chat tile in
 * context (isolated render / tests) - callers then render the reference as
 * non-interactive.
 */
export function useScrollToChatBlock(): ScrollToChatBlock | null {
  return use(ChatScrollToBlockContext);
}

/**
 * Loads a transcript row in the Detailed view while another view is on screen,
 * and keeps it until the returned release, so that a switch which lands on the
 * row finds it there.
 */
export type HoldDetailedRow = (rowId: string) => () => void;

export const ChatHoldDetailedRowContext = createContext<HoldDetailedRow | null>(
  null,
);

/** Holds `rowId` while the caller is mounted; `null` holds nothing. */
export function useHoldDetailedRow(rowId: string | null): void {
  const holdRow = use(ChatHoldDetailedRowContext);
  useEffect(
    () => (rowId === null ? undefined : holdRow?.(rowId)),
    [holdRow, rowId],
  );
}
