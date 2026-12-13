import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  liveThreadAnchorId,
  threadDisplayTitle,
} from "@/lib/bots-in-tasks/start-thread";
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
    Object.hasOwn(s.chats.byId, thread.id)
      ? liveThreadAnchorId(s.chats.byId[thread.id])
      : null,
  );
  const anchorText = useThreadAnchorText({
    taskId: input.epicId,
    botChatId: bot.id,
    botHostId: bot.hostId ?? input.sessionHostId,
    anchorMessageId,
  });
  return threadDisplayTitle(thread.title, anchorText);
}
