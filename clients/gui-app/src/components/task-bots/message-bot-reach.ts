import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  answersAsAgent,
  chatReadOnlyReasonAnswered,
} from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import { taskBotRows } from "@/components/task-bots/message-bot-about-chat";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  chatPowersIn,
  readChatPowersFacts,
  statedKindOn,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { displayTitle } from "@/lib/display-title";
import {
  getChatSessionRegistry,
  readTileSessionSelection,
} from "@/lib/registries/chat-session-registry";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";

/** The tab a task's bot opens as: its live chat, or its published copy. */
export function botTileRef(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): EpicCanvasTileRef {
  return taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
  });
}

/**
 * The open task's bot `botId` as it is now, when it is one the person could
 * write to: a live bot of the task, the person's own and not on its way to
 * another computer. `null` otherwise, an archived one included.
 */
export function currentOwnBot(
  taskId: string,
  botId: string,
): TaskChatRow | null {
  const task = getOpenEpicRegistry().peek(taskId);
  if (task === null) return null;
  const bot = taskBotRows(task.store.getState()).find(
    (row) => row.id === botId,
  );
  if (bot === undefined || !bot.ownedByViewer || bot.pendingMove) return null;
  return bot;
}

/**
 * Whether "Message <bot>" offers the task's bot `botId`: the person's own
 * live bot, open to people as the task sees it (an older computer's bot is
 * not), and not known to open read-only: its computer refusing the task's
 * store, or a tab of it open as its published copy. A guess about where the
 * message can go, read from the task alone; whether the box that opens takes
 * it is decided by that box ({@link presentedBotSession}).
 */
export function botOfferable(
  taskId: string,
  botId: string,
  sessionHostId: string,
): boolean {
  const task = getOpenEpicRegistry().peek(taskId);
  if (task === null) return false;
  const bot = currentOwnBot(taskId, botId);
  if (bot === null) return false;
  const laneHostId = getEpicSessionHandleHostId(task);
  const powers = chatPowersIn(
    task.store.getState(),
    { chatId: bot.id, hostId: bot.hostId },
    laneHostId,
    readChatPowersFacts(bot.id, bot.hostId, laneHostId),
  );
  if (powers !== "full") return false;
  if (readHostRefusesEpicStore(bot.hostId, taskId)) return false;
  return !hasPublishedTab(taskId, bot.id, bot.hostId ?? sessionHostId);
}

/**
 * The tab of the task's bot that the task shows now: the active tab of the
 * focused pane when it is one of the bot's, else the first tab of the bot in
 * the task's header. `null` while none is open.
 */
export function presentedBotTile(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): { readonly instanceId: string; readonly ref: EpicCanvasTileRef } | null {
  const canvas = taskCanvas(taskId);
  if (canvas === null) return null;
  const hostId = bot.hostId ?? sessionHostId;
  const pane =
    canvas.root === null || canvas.activePaneId === null
      ? null
      : findPaneById(canvas.root, canvas.activePaneId);
  const activeId = pane?.activeTabId ?? null;
  const active =
    activeId === null ? undefined : canvas.tilesByInstanceId[activeId];
  if (activeId !== null && active !== undefined) {
    if (isTileOfChat(active, bot.id, hostId)) {
      return { instanceId: activeId, ref: active };
    }
  }
  for (const [instanceId, ref] of Object.entries(canvas.tilesByInstanceId)) {
    if (ref !== undefined && isTileOfChat(ref, bot.id, hostId)) {
      return { instanceId, ref };
    }
  }
  return null;
}

/**
 * The session the chat tile `instanceId` of the task's bot has selected, as
 * its binding recorded it: the one its message box writes through. `null`
 * while it has selected none, or the session it recorded is gone or rebuilt.
 */
export function presentedBotSession(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
  instanceId: string,
): ChatSessionStoreHandle | null {
  const selection = readTileSessionSelection(instanceId);
  if (selection === null) return null;
  const registry = getChatSessionRegistry();
  const hostId = bot.hostId ?? sessionHostId;
  for (const servingHostId of [hostId, POOL_HOST_ID]) {
    const session = registry.peek(taskId, selection.address, servingHostId);
    if (session?.sessionGeneration === selection.sessionGeneration) {
      return session;
    }
  }
  return null;
}

/**
 * Whether the message box a chat tile draws over `session` takes a person's
 * message: by the reads the chat tile closes its box with - a read-only copy
 * from the pool, the chat stated or answered an agent's, and the reason its
 * own host gives (`answersAsAgent`, `chatReadOnlyReasonAnswered`).
 */
export function botSessionTakesMessage(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
  session: ChatSessionStoreHandle,
): boolean {
  if (session.readOnlyPool === true) return false;
  const task = getOpenEpicRegistry().peek(taskId);
  if (task === null) return false;
  const state = task.store.getState();
  const laneHostId = getEpicSessionHandleHostId(task);
  const chat = { chatId: bot.id, hostId: bot.hostId };
  const conversation = session.store.getState();
  const answer = conversation.personWrite;
  if (statedKindOn(state, chat, laneHostId) === "agent") return false;
  if (answersAsAgent(answer)) return false;
  const hostId = bot.hostId ?? sessionHostId;
  const powers = chatPowersIn(
    state,
    chat,
    laneHostId,
    readChatPowersFacts(bot.id, bot.hostId, laneHostId),
  );
  return (
    powers !== "set-aside" &&
    chatReadOnlyReasonAnswered(powers, answer, {
      live: true,
      mayAct: conversation.access?.canAct === true,
      hostId,
      onLaneHost: hostId === laneHostId,
    }) === null
  );
}

function taskCanvas(taskId: string): EpicCanvasState | null {
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.resolveTabIdForEpic(taskId);
  if (tabId === null) return null;
  return canvasStore.canvasByTabId[tabId] ?? null;
}

function isTileOfChat(
  ref: EpicCanvasTileRef,
  chatId: string,
  hostId: string,
): boolean {
  if (isPublishedChatTileRef(ref)) {
    return ref.chatId === chatId && ref.ownerHostId === hostId;
  }
  return ref.type === "chat" && ref.id === chatId && ref.hostId === hostId;
}

/** Whether a tab of the task shows the chat `chatId` of `hostId` as its published copy. */
function hasPublishedTab(
  taskId: string,
  chatId: string,
  hostId: string,
): boolean {
  const canvas = taskCanvas(taskId);
  if (canvas === null) return false;
  return Object.values(canvas.tilesByInstanceId).some(
    (ref) =>
      ref !== undefined &&
      isPublishedChatTileRef(ref) &&
      ref.chatId === chatId &&
      ref.ownerHostId === hostId,
  );
}
