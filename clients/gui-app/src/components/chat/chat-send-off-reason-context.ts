import { createContext, use } from "react";

/**
 * Why the chat's own sends (next steps, Implement, an edit's Send, a reaction)
 * are off while its sandbox isn't awake or its agent can't start on this
 * computer, or `null` when that is not what holds them.
 *
 * A context the buttons read themselves, not part of the actions the rows are
 * given: a download's percent moves it, and only the buttons redraw for that.
 */
export const ChatSendOffReasonContext = createContext<string | null>(null);

export function useChatSendOffReason(): string | null {
  return use(ChatSendOffReasonContext);
}

/** A button that is off and says why: it keeps focus and hover for that. */
export const OFF_WITH_REASON_CLASS_NAME =
  "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
