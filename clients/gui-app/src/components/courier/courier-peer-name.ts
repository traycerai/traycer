import { useCallback } from "react";
import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
import { courierPeerName } from "@/components/courier/courier-bot-exchanges";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** A chat's name in its open task, `null` for none, as a line names it (`courierPeerName`). */
export function courierPeerNameIn(
  task: OpenEpicState | null,
  chatId: string,
): string {
  if (task === null) return courierPeerName(chatId, "", "bot");
  return courierPeerName(
    chatId,
    chatRow(task.chats.byId, chatId)?.title ?? "",
    chatTitleKindIn(task, chatId) === "thread" ? "thread" : "bot",
  );
}

export function useCourierPeerName(chatId: string): string {
  useNamedChat(chatId, true);
  return useMaybeEpicStore(
    useCallback((task) => courierPeerNameIn(task, chatId), [chatId]),
    courierPeerNameIn(null, chatId),
  );
}
