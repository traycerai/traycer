import { createContext, type ReactNode } from "react";

/** Whether the session surface is read-only, including layout editing. */
export const ChatStatusReadOnlyContext = createContext(false);

/**
 * Whether the transcript is of a chat the person may only watch. A sandbox
 * card then offers no action, as the dock's sandbox rows do.
 */
export const ChatViewerContext = createContext(false);

export interface ChatStatusExtraRow {
  readonly id: string;
  readonly content: ReactNode;
  readonly countable: boolean;
}

export const ChatStatusExtraRowsContext = createContext<
  readonly ChatStatusExtraRow[]
>([]);
export const ChatStatusFreshContext = createContext(true);
