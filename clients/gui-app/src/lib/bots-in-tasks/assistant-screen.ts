import {
  flattenMobileTiles,
  tileChatId,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  useEpicCanvasStore,
  type CanvasTiles,
} from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { newestSettledBotId } from "./newest-settled-bot";
import { taskChatCensus, type TaskChatCensusState } from "./task-chat-census";

/**
 * The assistant's task is one screen: the chat of its bot, with whatever the
 * person opens from it shown in a modal over it. A saved layout may hold other
 * tiles; they stay in it and are never drawn.
 */

/** Whether the header tab `tabId` is the assistant's, read outside React. */
export function isAssistantTab(tabId: string): boolean {
  const epicId = useEpicCanvasStore.getState().tabsById[tabId]?.epicId;
  return epicId !== undefined && epicId === readAssistantTaskId();
}

/** The bot whose chat the screen is, or `null` until the task's records name it. */
export function assistantBotChatId(state: TaskChatCensusState): string | null {
  return newestSettledBotId(state.chats, taskChatCensus(state));
}

/**
 * The one tile the assistant's canvas draws: its bot's chat, or `null` while
 * the canvas has no tab for it or the bot is not known. A saved layout does not
 * say which of its chats is the bot's: any of them can be a worker's.
 */
export function assistantChatTile(
  canvas: EpicCanvasState,
  botChatId: string | null,
): MobileTileSelection | null {
  if (botChatId === null) return null;
  return (
    flattenMobileTiles(canvas).find(
      ({ ref }) => tileChatId(ref) === botChatId,
    ) ?? null
  );
}

/**
 * What a chat is on the assistant's screen: the one the screen is, another one,
 * or not known until the task's records name its bot.
 */
export type AssistantChatRole = "own" | "other" | "unknown";

/** The role of `chatId`, read outside React. */
export function assistantChatRole(
  epicId: string,
  chatId: string,
): AssistantChatRole {
  const botChatId = readAssistantBotChatId(epicId);
  if (botChatId === null) return "unknown";
  return botChatId === chatId ? "own" : "other";
}

/** The one tile the assistant's canvas draws, read outside React. */
export function readAssistantChatTile(
  epicId: string,
  canvas: EpicCanvasState,
): EpicCanvasTileRef | null {
  return assistantChatTile(canvas, readAssistantBotChatId(epicId))?.ref ?? null;
}

/**
 * The canvas an open of chat `chatId` lands on: the tab's own, and on the
 * assistant's screen its modal's for every chat but its bot's.
 */
export function canvasOfChat(
  state: CanvasTiles,
  tabId: string,
  chatId: string,
): EpicCanvasState | undefined {
  const epicId = state.tabsById[tabId]?.epicId;
  return epicId === undefined ||
    epicId !== readAssistantTaskId() ||
    assistantChatRole(epicId, chatId) === "own"
    ? state.canvasByTabId[tabId]
    : state.modalCanvasByTabId[tabId];
}

function readAssistantBotChatId(epicId: string): string | null {
  const session = getOpenEpicRegistry().peek(epicId);
  return session === null ? null : assistantBotChatId(session.store.getState());
}
