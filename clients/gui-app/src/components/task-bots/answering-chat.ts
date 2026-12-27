import { useCallback, useSyncExternalStore } from "react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { chatRow } from "@/components/task-bots/chat-rows";
import { personCanWriteIn } from "@/components/task-bots/recipients";
import { workerOwnerForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import {
  chatPowersIn,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { subscribeHostOlderThanDataRefusal } from "@/lib/chats/host-older-than-data-refusals";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The bot or thread that answers for the worker `chatId`: the nearest chat
 * above it that is not a worker, while the person can write in it. `null` for
 * a chat that is no worker, and where that chat could not show the person what
 * the worker asks (archived, moving, a teammate's, or read-only).
 */
export function answeringChat(
  taskId: string,
  chatId: string,
): ChatProjection | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const ownerId = workerOwnerForTask(taskId, chatId);
  const sessionHostId = getEpicSessionHandleHostId(handle);
  if (ownerId === chatId || sessionHostId === null) return null;
  const state = handle.store.getState();
  const owner = chatRow(state.chats.byId, ownerId);
  if (owner === null || owner.archivedAt !== null || owner.pendingMove) {
    return null;
  }
  const hostId = owner.hostId ?? sessionHostId;
  const powers = chatPowersIn(
    state,
    { chatId: ownerId, hostId },
    sessionHostId,
    readChatPowersFacts(ownerId, hostId, sessionHostId),
  );
  return powers === "full" && personCanWriteIn(state, owner, sessionHostId)
    ? owner
    : null;
}

/** {@link answeringChat}, as the task and that chat's computer change. */
export function useAnsweringChat(
  taskId: string,
  chatId: string,
): ChatProjection | null {
  const read = useCallback(
    () => answeringChat(taskId, chatId),
    [taskId, chatId],
  );
  const subscribeTask = useCallback(
    (listener: () => void) =>
      subscribeToRegisteredEpics(getOpenEpicRegistry(), [taskId], listener),
    [taskId],
  );
  // The chat above, whether or not it can answer now: its computer decides.
  const ownerHostId = useSyncExternalStore(
    subscribeTask,
    () => ownerHost(taskId, chatId),
    () => null,
  );
  const subscribe = useCallback(
    (listener: () => void) => {
      // The canvas too: an open published copy of that chat takes no answer.
      const stops = [
        subscribeTask(listener),
        useEpicCanvasStore.subscribe(listener),
      ];
      if (ownerHostId !== null) {
        stops.push(
          subscribeHostOlderThanDataRefusal(ownerHostId, taskId, listener),
          subscribeHostRowChanged(ownerHostId, listener),
        );
      }
      return () => {
        for (const stop of stops) stop();
      };
    },
    [ownerHostId, subscribeTask, taskId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

function ownerHost(taskId: string, chatId: string): string | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const owner = chatRow(
    handle.store.getState().chats.byId,
    workerOwnerForTask(taskId, chatId),
  );
  return owner?.hostId ?? getEpicSessionHandleHostId(handle);
}
