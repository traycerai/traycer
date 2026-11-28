import { taskPanelChatList } from "@/components/task-bots/chat-rows";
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
import { isTaskSkill } from "./task-artifacts-model";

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
  const { chats, tuiAgents } = handle.store.getState();
  const list = taskPanelChatList(chats, tuiAgents, chatId);
  if (list === null) return;
  if (list === "threads") {
    const chat = chats.byId[chatId];
    if (
      !isThreadFollowed(useThreadReadStore.getState(), chat, chat.ownedByViewer)
    ) {
      useTaskPanelStore.getState().setThreadFilter("all");
    }
  }
  revealIn(tabId, list, chatId);
}

/**
 * Reveals a skill's row in Skills, which its old sidebar panel (Artifacts)
 * does not list. False for an artifact that is not one of the task's skills.
 */
export function revealSkillInTaskPanel(
  handle: OpenEpicStoreHandle,
  tabId: string,
  artifactId: string,
): boolean {
  if (!isTaskSkill(handle.store.getState().artifacts, artifactId)) return false;
  revealIn(tabId, "skills", artifactId);
  return true;
}

function revealIn(tabId: string, view: TaskPanelView, nodeId: string): void {
  requestSidebarNodeReveal(tabId, nodeId);
  useTaskPanelStore.getState().showView(tabId, view);
  useLeftPanelStore.getState().setMainCollapsed(tabId, false);
}
