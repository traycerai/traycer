import { createContext } from "react";

import { quoteSnapshotIntoDraft } from "./quote-snapshot-into-draft";
import type { QuoteSelectionSnapshot } from "./use-quote-selection";

/**
 * The conversation a selection was quoted from: a chat and the task it is in,
 * or `null` for a conversation in no task (a bot's thread).
 */
export interface QuoteSinkChat {
  readonly epicId: string | null;
  readonly chatId: string;
}

/**
 * Where a quoted selection of `chat` goes, for both triggers: the floating
 * popover's button and a native shell's edit-menu item. Clears the browser
 * selection it came from.
 */
export type QuoteSink = (
  chat: QuoteSinkChat,
  snapshot: QuoteSelectionSnapshot,
) => void;

/**
 * The quote sink of the transcripts below. A task chat's draft by default; a
 * bot's channel puts the quote in the box of the conversation it was selected
 * in, the channel's or the open thread's (`bot-channel-view.tsx`), and `null`
 * offers no quote at all, for a view with no box to put it in (a bot's
 * session).
 */
export const QuoteSinkContext = createContext<QuoteSink | null>(
  quoteSnapshotIntoDraft,
);
