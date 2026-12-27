import { useCallback, useSyncExternalStore } from "react";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { descendantAgentChats } from "@/components/chat/use-open-chat-requests";
import { chatRow } from "@/components/task-bots/chat-rows";
import { personCanWriteIn } from "@/components/task-bots/recipients";
import { readPoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { workerOwnerForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import {
  chatPowersIn,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { subscribeHostOlderThanDataRefusal } from "@/lib/chats/host-older-than-data-refusals";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { effectiveChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

/**
 * The bot or thread that answers for the worker `chatId` on `workerHostId`:
 * the nearest chat above it that is not a worker, while the person can write in
 * it. `null` for a chat that is no worker, and where that chat could not show
 * the person what the worker asks: it is archived, moving, a teammate's or
 * read-only, its task is moving, its computer is out of reach, or it lists a
 * chat of the same id on another computer.
 */
export function answeringChat(
  taskId: string,
  chatId: string,
  workerHostId: string | null,
): ChatProjection | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const ownerId = workerOwnerForTask(taskId, chatId);
  const sessionHostId = getEpicSessionHandleHostId(handle);
  if (ownerId === chatId || sessionHostId === null) return null;
  // A moving task closes every chat's input, and the requests above it.
  if (useTaskMoveDialogStore.getState().frozenTasks.has(taskId)) return null;
  const state = handle.store.getState();
  const owner = chatRow(state.chats.byId, ownerId);
  if (owner === null || owner.archivedAt !== null || owner.pendingMove) {
    return null;
  }
  const listed = descendantAgentChats(state.chats, ownerId).some(
    (chat) => chat.id === chatId && chat.hostId === workerHostId,
  );
  const hostId = owner.hostId ?? sessionHostId;
  if (
    !listed ||
    computerOutOfReach(hostId, sessionHostId) ||
    openedReadOnly(taskId, ownerId, hostId)
  ) {
    return null;
  }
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

/** Whether `hostId` can't open a chat now, as far as this window knows. */
function computerOutOfReach(hostId: string, sessionHostId: string): boolean {
  if (readPoolComputerUnavailable(hostId)) return true;
  if (hasReadyRemoteSession(hostId)) return false;
  const lease = useSelectionAuthorityStore
    .getState()
    .leases.find((candidate) => candidate.hostId === hostId);
  if (lease?.status === "dead") return true;
  const entry = readHostDirectoryEntry(hostId);
  // The computer that serves this task needs no row to be reached.
  if (entry === null) return hostId !== sessionHostId;
  return isLocalHostBootingEntry(entry) || hostUnavailability(entry) !== null;
}

/**
 * Whether the chat is open in this window and its computer refuses the person's
 * messages there, which closes the place it shows its workers' cards in. One
 * that has not answered yet, or is not open, is not known to.
 */
function openedReadOnly(
  taskId: string,
  chatId: string,
  hostId: string,
): boolean {
  const session = getChatSessionRegistry().peek(taskId, chatId, hostId);
  if (session === null) return false;
  const { kind } = effectiveChatAccessVerdict(session.store.getState());
  return kind === "refused" || kind === "unavailable";
}

/** Calls back as the chat's session here opens, closes or changes its answer. */
function subscribeChatAccess(
  taskId: string,
  chatId: string,
  hostId: string,
  listener: () => void,
): () => void {
  const registry = getChatSessionRegistry();
  let stopSession = (): void => undefined;
  let held = registry.peek(taskId, chatId, hostId);
  const follow = (): void => {
    stopSession();
    stopSession =
      held?.store.subscribe((state, previous) => {
        if (
          effectiveChatAccessVerdict(state) !==
          effectiveChatAccessVerdict(previous)
        ) {
          listener();
        }
      }) ?? (() => undefined);
  };
  follow();
  const stopRegistry = registry.subscribe(() => {
    const next = registry.peek(taskId, chatId, hostId);
    if (next === held) return;
    held = next;
    follow();
    listener();
  });
  return () => {
    stopRegistry();
    stopSession();
  };
}

/** {@link answeringChat}, as the task and that chat's computer change. */
export function useAnsweringChat(
  taskId: string,
  chatId: string,
  workerHostId: string | null,
): ChatProjection | null {
  const read = useCallback(
    () => answeringChat(taskId, chatId, workerHostId),
    [taskId, chatId, workerHostId],
  );
  const subscribeTask = useCallback(
    (listener: () => void) =>
      subscribeToRegisteredEpics(getOpenEpicRegistry(), [taskId], listener),
    [taskId],
  );
  // The chat above, whether or not it can answer now, and its computer: each
  // can arrive or change after this mounts, and both decide what to follow.
  const ownerId = useSyncExternalStore(
    subscribeTask,
    () => workerOwnerForTask(taskId, chatId),
    () => chatId,
  );
  const ownerHostId = useSyncExternalStore(
    subscribeTask,
    () => chatHost(taskId, ownerId),
    () => null,
  );
  const subscribe = useCallback(
    (listener: () => void) => {
      // The canvas too: an open published copy of that chat takes no answer.
      const stops = [
        subscribeTask(listener),
        useEpicCanvasStore.subscribe(listener),
        useTaskMoveDialogStore.subscribe(listener),
      ];
      if (ownerHostId !== null) {
        stops.push(
          subscribeHostOlderThanDataRefusal(ownerHostId, taskId, listener),
          subscribeHostRowChanged(ownerHostId, listener),
          subscribeNegotiatedManifests(listener),
          subscribeRemoteSessionReadiness(listener),
          useSelectionAuthorityStore.subscribe(listener),
          subscribeChatAccess(taskId, ownerId, ownerHostId, listener),
        );
      }
      return () => {
        for (const stop of stops) stop();
      };
    },
    [ownerHostId, ownerId, subscribeTask, taskId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** The computer the chat runs on, as far as the open task knows. */
function chatHost(taskId: string, chatId: string): string | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const chat = chatRow(handle.store.getState().chats.byId, chatId);
  return chat?.hostId ?? getEpicSessionHandleHostId(handle);
}
