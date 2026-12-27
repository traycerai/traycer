import { createContext, useContext } from "react";

/** Which bot a conversation belongs to, for the actions on its bubbles. */
export interface CourierChatScope {
  readonly taskId: string;
  readonly chatId: string;
  /** The host the conversation's tab is bound to. */
  readonly hostId: string | null;
  /** The bot itself in its own chat, or the bot a thread belongs to. */
  readonly botChatId: string;
  /** The bot's name, or a generic one while it has none here. */
  readonly botName: string;
  /**
   * The bot's own title, `null` while the task has not loaded the bot's chat
   * or the bot has no title: what names it where a generic word would read
   * as a name.
   */
  readonly botTitle: string | null;
  /**
   * Whether a bubble here can start a thread of the bot: from its message in
   * the bot's own conversation, or, on the bot's bubbles in a thread, as
   * another thread of the bot forked from this one (`CourierSiblingThreads`).
   */
  readonly canCreateThread: boolean;
}

/** An unread task list can still supply the bot (`undefined`). Outside
 * that wait, a conversation without actions has a `null` scope. */
export const CourierChatScopeContext = createContext<
  CourierChatScope | null | undefined
>(null);

export function useCourierChatScope(): CourierChatScope | null {
  return useContext(CourierChatScopeContext) ?? null;
}
