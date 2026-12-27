import { useMemo } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ThreadBot,
  TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useListedCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";

/**
 * The task's record of a chat of the bot's owner. A fork keeps its source's
 * id, so a record of another owner is another chat.
 */
export function ownersChatRow(
  chats: ChatsSlice,
  ownerUserId: string,
  chatId: string,
): ChatProjection | null {
  const chat = chatRow(chats.byId, chatId);
  return chat === null || (chat.userId !== null && chat.userId !== ownerUserId)
    ? null
    : chat;
}

/** The id of the bot a chat is a thread of; null for a chat that is no thread. */
function useThreadParentId(chat: ConnectorBotKey | null): string | null {
  const ownerUserId = chat?.botOwnerKey ?? "";
  // Undefined while the task has no record of the chat.
  const recordedId = useMaybeEpicStore(({ chats }) => {
    if (chat === null) return null;
    const row = ownersChatRow(chats, ownerUserId, chat.botChatId);
    return row === null ? undefined : threadParentId(row);
  }, undefined);
  const listed = useListedCloudChat({
    epicId: chat?.taskId ?? "",
    ownerUserId: recordedId !== undefined ? null : ownerUserId,
    chatId: chat?.botChatId ?? "",
  });
  return recordedId ?? listed?.threadOf ?? null;
}

function useChatHostId(chat: ConnectorBotKey | null): string | null {
  const ownerUserId = chat?.botOwnerKey ?? "";
  const recordedId = useMaybeEpicStore(
    ({ chats }) =>
      chat === null
        ? null
        : (ownersChatRow(chats, ownerUserId, chat.botChatId)?.hostId ?? null),
    null,
  );
  const listed = useListedCloudChat({
    epicId: chat?.taskId ?? "",
    ownerUserId: chat === null || recordedId !== null ? null : ownerUserId,
    chatId: chat?.botChatId ?? "",
  });
  return recordedId ?? listed?.ownerHostId ?? null;
}

/**
 * The bot a thread belongs to, which has the thread's owner; null for a chat
 * that is no thread. The task's own records hold no teammate's chat, so the
 * cloud's list says what those are. A fork can have the id of a chat of the
 * person's own: with `openOwnerId`, the owner of the chat that is open, another
 * owner's record names no bot for it.
 */
export function useThreadBot(
  chat: ConnectorBotKey | null,
  openOwnerId: string | undefined,
): ThreadBot | null {
  const thread =
    openOwnerId === undefined || chat?.botOwnerKey === openOwnerId
      ? chat
      : null;
  const botChatId = useThreadParentId(thread);
  const key = useMemo(
    () =>
      thread === null || botChatId === null ? null : { ...thread, botChatId },
    [thread, botChatId],
  );
  const hostId = useChatHostId(key);
  return useMemo(() => (key === null ? null : { key, hostId }), [key, hostId]);
}

/** The bot whose webhooks a chat's cards are for, and its computer. */
export function webhookBotOf(session: TriggerProposalSession): ThreadBot {
  return session.threadBot ?? { key: session.bot, hostId: session.hostId };
}
