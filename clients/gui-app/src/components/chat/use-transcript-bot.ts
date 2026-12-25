import { use, useMemo } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  ChatOwnerContext,
  useMaybeChatTranscript,
} from "@/components/chat/chat-transcript-context";
import { cloudBotOf } from "@/components/task-bots/task-panel/teammate-task-chats";
import { useTaskCloudChats } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";

export interface TranscriptBot {
  readonly key: ConnectorBotKey;
  readonly name: string;
}

/**
 * The bot of the chat a transcript shows, from the task's cloud chat list: the
 * task's own records hold no teammate's chat. `wanted` is false where those
 * records name the bot.
 */
export function useTranscriptBot(wanted: boolean): TranscriptBot | null {
  const taskId = useMaybeOpenEpicId() ?? "";
  const chatId = useMaybeChatTranscript()?.chatId ?? null;
  const ownerUserId = use(ChatOwnerContext);
  const rows = useTaskCloudChats(wanted ? taskId : "");
  return useMemo(() => {
    if (rows === undefined || chatId === null || ownerUserId === null)
      return null;
    const bot = cloudBotOf(rows, { taskId, chatId, ownerUserId });
    return bot === null
      ? null
      : {
          key: {
            taskId,
            botOwnerKey: ownerUserId,
            botChatId: bot.identity.chatId,
          },
          name: displayTitle(bot.title ?? "", "bot"),
        };
  }, [chatId, ownerUserId, rows, taskId]);
}
