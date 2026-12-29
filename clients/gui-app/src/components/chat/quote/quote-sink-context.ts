import { createContext, type ReactNode } from "react";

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
 * popover's button and a native shell's edit-menu item. Returns true and
 * clears the selection only when the destination accepts the quote.
 */
export type QuoteSink = (
  chat: QuoteSinkChat,
  snapshot: QuoteSelectionSnapshot,
) => boolean;

export interface QuoteDestination {
  readonly label: string | null;
  readonly icon?: ReactNode;
  readonly place: QuoteSink;
}

/** Resolve only on selection. A worker's destination depends on the current
 * task membership and on which bot tabs can still be written in. */
export type ReadQuoteDestination = () => QuoteDestination | null;
export const chatQuoteDestination: ReadQuoteDestination = () => ({
  label: null,
  place: quoteSnapshotIntoDraft,
});

export const QuoteSinkContext = createContext<ReadQuoteDestination | null>(
  chatQuoteDestination,
);
