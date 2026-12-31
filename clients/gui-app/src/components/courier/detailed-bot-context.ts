import { createContext, use } from "react";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";

/** The bot whose chat or thread a reply's quote is drawn in. */
export interface ReplyQuoteBot {
  /** The chat or thread itself. */
  readonly chatId: string;
  /** The bot, or `null` while the task does not hold the chat. */
  readonly botChatId: string | null;
  readonly botName: string | null;
}

/**
 * The bot of the chat or thread drawn below in its Detailed view; `null`
 * everywhere else. The conversation has its own `CourierChatScopeContext`,
 * which also turns on what only a conversation draws, so it is not provided
 * here.
 */
export const DetailedBotContext = createContext<ReplyQuoteBot | null>(null);

/** Whether the message is drawn in the Detailed view of a chat's tile. */
export function useInDetailedView(): boolean {
  return use(DetailedBotContext) !== null;
}

/** The bot a reply's quote reads its name, picture and colour from, in either view. */
export function useReplyQuoteBot(): ReplyQuoteBot | null {
  const conversation = useCourierChatScope();
  const detailed = use(DetailedBotContext);
  return conversation ?? detailed;
}
