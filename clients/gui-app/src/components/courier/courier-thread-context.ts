import { createContext, useContext } from "react";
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

/**
 * In a conversation between two bots or threads, the chat that wrote each
 * row, by message id; `null` in every other transcript.
 */
export const CourierRowAuthorsContext = createContext<ReadonlyMap<
  string,
  string
> | null>(null);

/**
 * Whether the chat below belongs to a team environment, as its tile says.
 * Only such a chat shows who wrote each run; `false` where no tile says.
 */
export const CourierTeamChatContext = createContext(false);

/**
 * Whether the chat below belongs to another person, as its tile says; `false`
 * where no tile says, or while its owner is not known.
 */
export const CourierTeammateChatContext = createContext(false);

/** The bot chat a conversation transcript belongs to, or `null` outside one. */
export const CourierChatIdContext = createContext<string | null>(null);

/** Detailed draws the same New divider, without the rest of the bot skin. */
export const DetailedUnreadRowContext = createContext<string | null>(null);

/** A press on New opens the exact reply hidden behind a connector line. */
export const RevealUnreadReplyContext = createContext<(() => void) | null>(
  null,
);

/** The first new activity line is separate from personal reply navigation. */
export const NewActivityLineContext = createContext<string | null>(null);
