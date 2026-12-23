import { createContext, type RefObject } from "react";

/**
 * The pane this chat's transcript is drawn in. The dock is drawn over it, but
 * not always inside it: a restored chat's dock has a pane of its own.
 */
export const ChatTranscriptPaneContext =
  createContext<RefObject<HTMLElement | null> | null>(null);
