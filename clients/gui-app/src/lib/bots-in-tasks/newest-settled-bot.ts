import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  classifiableChat,
  settledBotsForPane,
  type ClassifiableTaskChat,
  type TaskChatCensus,
} from "./classify-task-chat";

/**
 * The bot of a task most recently updated, or `null`. Archived chats, every
 * other role and a bot whose role rests on a parent the task has not shown
 * yet stay out.
 */
export function newestSettledBotId(
  chats: Pick<ChatsSlice, "allIds" | "byId">,
  /** The whole task's census, which reads each chat's role. */
  census: TaskChatCensus,
): string | null {
  const records: ClassifiableTaskChat[] = [];
  for (const id of chats.allIds) {
    if (!Object.hasOwn(chats.byId, id)) continue;
    records.push(classifiableChat(chats.byId[id]));
  }
  return (
    settledBotsForPane(records, census).find((bot) =>
      Object.hasOwn(chats.byId, bot.id),
    )?.id ?? null
  );
}
