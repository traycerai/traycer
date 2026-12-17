import { useMemo } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useUnlistedTaskBot } from "@/lib/bots-in-tasks/new-task-bot";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import type { TaskBotSummary } from "./task-bots-model";

/** Presentation only. The record list still decides when the chat exists. */
export function useFirstTaskBot(epicId: string): TaskBotSummary | null {
  const handoff = useNewTaskHandoff(epicId);
  const sessionHost = useEpicSessionHostId();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const unlisted = useUnlistedTaskBot(sessionHost, epicId);
  const chatId = handoff?.chatId ?? unlisted?.chatId ?? null;
  const hostId = handoff?.hostId ?? sessionHost;
  const createdAt = handoff?.createdAt ?? unlisted?.createdAt ?? 0;
  // A record on another computer under the same id is another chat.
  const projected = useMaybeEpicStore((state) => {
    if (chatId === null || !Object.hasOwn(state.chats.byId, chatId))
      return false;
    const listedHostId = state.chats.byId[chatId].hostId;
    return hostId === null || listedHostId === null || listedHostId === hostId;
  }, false);
  return useMemo(
    () =>
      chatId === null || userId === null || projected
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
            groupActivity: "working",
            groupFailed: false,
            threads: [],
            archivedThreadIds: [],
            failedHostIds: [],
            archivedThreads: [],
          },
    [chatId, createdAt, hostId, projected, userId],
  );
}
