import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import { useEpicStore } from "@/hooks/use-epic-store";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { TaskChatRow } from "./task-bots-model";

/** A thread row's name, the same one its chip and header show. */
export function useThreadDisplayTitle(input: {
  readonly epicId: string;
  readonly thread: TaskChatRow;
  readonly bot: TaskChatRow;
  readonly sessionHostId: string;
}): string {
  const { thread, bot } = input;
  const anchorMessageId = useEpicStore((s) =>
    Object.hasOwn(s.chats.byId, thread.id) &&
    (thread.hostId === null ||
      thread.userId === null ||
      s.chats.byId[thread.id].hostId === null ||
      s.chats.byId[thread.id].userId === null ||
      (s.chats.byId[thread.id].hostId === thread.hostId &&
        s.chats.byId[thread.id].userId === thread.userId))
      ? (s.chats.byId[thread.id].anchorMessageId ?? null)
      : null,
  );
  const externalTitle = useEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, thread.id)) return "";
    const chat = s.chats.byId[thread.id];
    if (
      thread.hostId === null ||
      chat.hostId !== thread.hostId ||
      chat.userId !== thread.userId ||
      chat.isTitleEditedByUser
    )
      return "";
    return chat.external?.title.trim() ?? "";
  });
  const anchorText = useThreadAnchorText({
    taskId: input.epicId,
    botChatId: bot.id,
    botHostId: bot.hostId ?? input.sessionHostId,
    anchorMessageId,
  });
  return threadDisplayTitle(externalTitle || thread.title, anchorText);
}
