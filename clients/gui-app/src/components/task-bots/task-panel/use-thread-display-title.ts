import { useEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import type { TaskChatRow } from "./task-bots-model";

/** A thread row's name, the same one its chip and header show. */
export function useThreadDisplayTitle(thread: TaskChatRow): string {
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
  return displayTitle(externalTitle || thread.title, "thread");
}
