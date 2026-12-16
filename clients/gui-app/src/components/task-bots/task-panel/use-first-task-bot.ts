import { useMemo } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import type { TaskBotSummary } from "./task-bots-model";

/** Presentation only. The record list still decides when the chat exists. */
export function useFirstTaskBot(epicId: string): TaskBotSummary | null {
  const handoff = useNewTaskHandoff(epicId);
  const chatId = handoff?.chatId ?? null;
  const hostId = handoff?.hostId ?? null;
  const userId = handoff?.userId ?? null;
  const createdAt = handoff?.createdAt ?? 0;
  const projected = useMaybeEpicStore(
    (state) => chatId !== null && Object.hasOwn(state.chats.byId, chatId),
    false,
  );
  return useMemo(
    () =>
      chatId === null || projected
        ? null
        : {
            opening: true,
            chat: {
              id: chatId,
              title: "",
              parentId: null,
              threadOf: null,
              chatKind: "bot",
              appearance: undefined,
              createdAt,
              updatedAt: createdAt,
              archivedAt: null,
              ownedByViewer: true,
              hostId,
              userId,
              starterUserId: userId,
              pendingMove: false,
            },
            state: {
              activity: "working",
              needsYou: null,
              failed: false,
              ownFailed: false,
              activeWorkers: 0,
            },
            threads: [],
            archivedThreadIds: [],
            failedHostIds: [],
            archivedThreads: [],
          },
    [chatId, createdAt, hostId, projected, userId],
  );
}
