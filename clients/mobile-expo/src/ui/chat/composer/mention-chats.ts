import { useMemo } from "react";
import {
  NO_TASK_BOT_MENTION_ENTRIES,
  taskBotMentionEntries,
  type TaskBotMentionEntries,
} from "@/components/chat/composer/picker/task-bot-mention-entries";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import type { ComputerClient } from "../../../client";
import type { Readable } from "../../../live/directory/plane";
import { openTask, type TaskLive } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";

const NO_TASK: Readable<TaskLive | null> = {
  get: () => null,
  subscribe: () => () => undefined,
};

export interface TaskChatMentions extends TaskBotMentionEntries {
  /** The bots in the person's own order, or null when it is not known. */
  readonly ordered: readonly EpicChatMentionEntry[] | null;
}

/** The task's bots, threads and workers as the `@` menu offers them. */
export function useTaskChats({
  computer,
  taskId,
  taskTitle,
  chatId,
}: {
  readonly computer: ComputerClient;
  readonly taskId: string | null;
  readonly taskTitle: string;
  readonly chatId: string | null;
}): TaskChatMentions {
  const task = useReadable<TaskLive | null>(
    taskId === null ? NO_TASK : openTask(computer, taskId),
  );
  const census = task?.census ?? null;
  const order = task?.botOrder ?? null;
  return useMemo(() => {
    const entries =
      census === null || taskId === null
        ? NO_TASK_BOT_MENTION_ENTRIES
        : taskBotMentionEntries({
            state: census,
            epicId: taskId,
            epicTitle: taskMentionTitleFromRawTitle(taskTitle),
            currentChatId: chatId,
          });
    return {
      ...entries,
      ordered:
        order === null
          ? null
          : ownBotsInOrder(entries.bots, (entry) => entry.chatId, order),
    };
  }, [census, order, taskId, taskTitle, chatId]);
}
