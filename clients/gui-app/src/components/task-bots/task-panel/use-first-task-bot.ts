import { useMemo, useSyncExternalStore } from "react";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useUnlistedTaskBot } from "@/lib/bots-in-tasks/new-task-bot";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import type { TaskBotActivity, TaskBotSummary } from "./task-bots-model";

const subscribeToNothing = () => () => undefined;

function useUnlistedBotActivity(
  epicId: string,
  chatId: string | null,
  hostId: string | null,
): TaskBotActivity {
  // Once the handoff is consumed the chat can finish a turn before its
  // bot record arrives. Its activity drives both the row and Add folder.
  const handle = useExistingChatSessionHandle(
    epicId,
    chatId ?? "",
    chatId === null ? null : hostId,
  );
  return useSyncExternalStore(
    handle?.store.subscribe ?? subscribeToNothing,
    (): TaskBotActivity => {
      const live = handle?.store.getState();
      if (!live?.snapshotLoaded) return "working";
      const indicator = chatActivityIndicator(live);
      if (indicator === "turn") return "working";
      return indicator === "background" ? "waiting" : "idle";
    },
  );
}

/** Presentation only. The record list still decides when the chat exists. */
export function useFirstTaskBot(epicId: string): TaskBotSummary | null {
  const handoff = useNewTaskHandoff(epicId);
  const sessionHost = useEpicSessionHostId();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const unlisted = useUnlistedTaskBot(sessionHost, epicId);
  const chatId = handoff?.chatId ?? unlisted?.chatId ?? null;
  const hostId = handoff?.hostId ?? sessionHost;
  const createdAt = handoff?.createdAt ?? unlisted?.createdAt ?? 0;
  const projected = useMaybeEpicStore(
    (state) => chatId !== null && Object.hasOwn(state.chats.byId, chatId),
    false,
  );
  const activity = useUnlistedBotActivity(
    epicId,
    (handoff === null || handoff.status === "delivered") && !projected
      ? chatId
      : null,
    hostId,
  );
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
              activity,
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
    [activity, chatId, createdAt, hostId, projected, userId],
  );
}
