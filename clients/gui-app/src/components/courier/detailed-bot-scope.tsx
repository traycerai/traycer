import { useCourierSkin } from "./courier-skin-context";
import { useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  DetailedBotContext,
  type ReplyQuoteBot,
} from "@/components/courier/detailed-bot-context";
import { botOfChat } from "@/components/courier/use-courier-chat-scope";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";

/** Around the Detailed view of a chat: the bot its replies' quotes are drawn for. */
export function DetailedBotScope(props: {
  readonly chatId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { chatId } = props;
  const focused = useCourierSkin();
  const bot = useMaybeEpicStoreWhen(
    useShallow((s) => botOfChat(s, chatId)),
    null,
    !focused,
  );
  const value = useMemo(
    (): ReplyQuoteBot => ({
      chatId,
      botChatId: bot?.botChatId ?? null,
      botName: bot?.botName ?? null,
    }),
    [bot, chatId],
  );
  return (
    <DetailedBotContext value={focused ? null : value}>
      {props.children}
    </DetailedBotContext>
  );
}
