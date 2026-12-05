import { createContext, useContext } from "react";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";

/**
 * The conversation's runs and separators for the transcript below,
 * or `null` in every other transcript. A row reads it rather than carrying the
 * marks on its model, so a row that is reused is still re-rendered when its
 * marks change.
 */
export const CourierThreadContext = createContext<CourierThreadMarks | null>(
  null,
);

export function useCourierThreadMarks(): CourierThreadMarks | null {
  return useContext(CourierThreadContext);
}

/** The bot chat a conversation transcript belongs to, or `null` outside one. */
export const CourierChatIdContext = createContext<string | null>(null);

/** The pull requests this chat opened, each with the turn whose call opened it. */
export interface CourierPullRequestCards {
  /** By the segment key (`courierSegmentKey`) of the bubble the cards follow. */
  readonly byBubble: ReadonlyMap<string, ReadonlyArray<PrLightItem>>;
  /** By the message id of the row whose last item carries the cards, for calls no bubble followed. */
  readonly byMessageId: ReadonlyMap<string, ReadonlyArray<PrLightItem>>;
  /**
   * By the message id of the first drawn row, which the cards sit above: for
   * calls with no row drawn before them, in a turn the view draws nothing of.
   */
  readonly aboveMessageId: ReadonlyMap<string, ReadonlyArray<PrLightItem>>;
  /**
   * Every card, while the conversation draws no row at all, placeholders of
   * history not loaded yet aside: drawn on their own, after the header and
   * every row. Empty once a row is drawn.
   */
  readonly standalone: ReadonlyArray<PrLightItem>;
  /** Shows the task's changes, where the pull requests are. */
  readonly open: () => void;
}

export const CourierPullRequestCardsContext =
  createContext<CourierPullRequestCards | null>(null);
