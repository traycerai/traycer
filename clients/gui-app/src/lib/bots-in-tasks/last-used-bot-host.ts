import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { startedByViewer } from "@/components/task-bots/task-panel/task-thread-state";
import { taskChatRowOf } from "@/components/task-bots/task-panel/task-bots-model";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { classifiableChat, isSettledBot } from "./classify-task-chat";
import { taskChatCensus } from "./task-chat-census";

/**
 * The host of the newest bot the signed-in person started in the task,
 * archived ones included, or `null` before there is one. Read from the task's
 * chats, so every device and an older task answer alike.
 */
export function lastUsedBotHostId(
  state: OpenEpicState,
  viewerId: string | null,
): string | null {
  const census = taskChatCensus(state);
  const creating = new Set(state.recordStandIns.pendingChatIds);
  // One still being created is stamped by this device, the listed ones by
  // their hosts, so the two clocks are never compared.
  const newer = (left: ChatProjection, right: ChatProjection): number =>
    Number(creating.has(right.id)) - Number(creating.has(left.id)) ||
    right.createdAt - left.createdAt ||
    right.id.localeCompare(left.id);
  let newest: ChatProjection | null = null;
  for (const id of state.chats.allIds) {
    const chat = state.chats.byId[id];
    if (
      !chat.hostId ||
      chat.hostId === POOL_HOST_ID ||
      (newest !== null && newer(newest, chat) <= 0) ||
      !isSettledBot(classifiableChat(chat), census) ||
      !startedByViewer(taskChatRowOf(chat, state.chatRecordStarters), viewerId)
    )
      continue;
    newest = chat;
  }
  return newest?.hostId ?? null;
}
