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

/** The pull requests this chat opened, each under the bot turn that opened it. */
export interface CourierPullRequestCards {
  /** By the message id of the row whose last item carries the cards. */
  readonly byMessageId: ReadonlyMap<string, ReadonlyArray<PrLightItem>>;
  /** Shows the task's changes, where the pull requests are. */
  readonly open: () => void;
}

export const CourierPullRequestCardsContext =
  createContext<CourierPullRequestCards | null>(null);
