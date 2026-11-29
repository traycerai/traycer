import {
  taskPanelChatList,
  type PanelRowRef,
} from "@/components/task-bots/chat-rows";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  TILE_KIND_PUBLISHED_CHAT,
  TILE_KIND_SNAPSHOT_DIFF,
} from "@/stores/epics/canvas/tile-kinds";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import {
  useTaskPanelStore,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import {
  isThreadFollowed,
  useThreadReadStore,
} from "@/stores/task-bots/thread-read-store";
import { taskSkillRowId } from "./task-artifacts-model";

/** The chat a tile shows, whose row a reveal lands on; null for any other tile. */
export function revealedChatIdOf(tab: EpicCanvasTileRef): string | null {
  switch (tab.type) {
    case "chat":
      return tab.id;
    case TILE_KIND_PUBLISHED_CHAT:
      return tab.chatId;
    case TILE_KIND_SNAPSHOT_DIFF:
      return tab.diff.chatId;
    default:
      return null;
  }
}

/** The task panel row a tile's reveal lands on; null for any other tile. */
export function revealedPanelRowOf(tab: EpicCanvasTileRef): PanelRowRef | null {
  if (tab.type === "terminal-agent")
    return { kind: "terminal-agent", id: tab.id };
  const chatId = revealedChatIdOf(tab);
  return chatId === null ? null : { kind: "chat", id: chatId };
}

/**
 * Shows the list that has a row for a chat and asks it to reveal the row: a
 * bot in Bots, a thread in Threads, switching Threads to every thread when
 * the person does not follow this one. Any other chat has no row, so nothing
 * moves.
 */
export function revealChatInTaskPanel(
  handle: OpenEpicStoreHandle,
  tabId: string,
  chatId: string,
): void {
  const state = handle.store.getState();
  const list = taskPanelChatList(state, chatId);
  if (list === null) return;
  if (list === "threads") {
    const chat = state.chats.byId[chatId];
    if (
      !isThreadFollowed(useThreadReadStore.getState(), chat, chat.ownedByViewer)
    ) {
      useTaskPanelStore.getState().setThreadFilter(tabId, "all");
    }
  }
  revealIn(tabId, list, chatId);
}

/**
 * Reveals the Skills row of an artifact in a skill's folder, which Artifacts
 * does not list: the skill itself, or the skill a file in its folder belongs
 * to. False for an artifact outside every skill.
 */
export function revealSkillInTaskPanel(
  handle: OpenEpicStoreHandle,
  tabId: string,
  artifactId: string,
): boolean {
  const rowId = taskSkillRowId(handle.store.getState().artifacts, artifactId);
  if (rowId === null) return false;
  revealIn(tabId, "skills", rowId);
  return true;
}

function revealIn(tabId: string, view: TaskPanelView, nodeId: string): void {
  requestSidebarNodeReveal(tabId, nodeId);
  useTaskPanelStore.getState().showView(tabId, view);
  useLeftPanelStore.getState().setMainCollapsed(tabId, false);
}
