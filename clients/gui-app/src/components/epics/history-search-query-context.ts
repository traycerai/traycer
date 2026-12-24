import { createContext } from "react";

/** What the History list is searched by; empty where a row is not a result. */
export const HistorySearchQueryContext = createContext("");

/** Whether the messages searched beside the tasks answered with none either. */
export const HistoryNoMessagesMatchContext = createContext(false);

/** What the button under "No tasks match" clears; `null` while none is shown. */
export type HistoryNoMatchClear = "search" | "filters" | null;

/**
 * Told that, so the search field and the toolbar do not offer the same thing
 * again.
 */
export const HistoryNoMatchClearContext = createContext<
  (clears: HistoryNoMatchClear) => void
>(() => undefined);
