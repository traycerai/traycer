import {
  taskPanelChatList,
  type PanelRowRef,
} from "@/components/task-bots/chat-rows";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  TILE_KIND_PUBLISHED_CHAT,
  TILE_KIND_SNAPSHOT_DIFF,
} from "@/stores/epics/canvas/tile-kinds";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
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

/** The sidebar row a chat or terminal-agent tile's reveal lands on; null for any other tile. */
export function revealedPanelRowOf(tab: EpicCanvasTileRef): PanelRowRef | null {
  if (tab.type === "terminal-agent")
    return { kind: "terminal-agent", id: tab.id };
  const chatId = revealedChatIdOf(tab);
  return chatId === null ? null : { kind: "chat", id: chatId };
}

/**
 * Shows the sidebar panel that has a row for a chat and asks it to reveal the
 * row: a bot in Bots, a thread in Threads, switching Threads to every thread
 * when the person does not follow this one. Any other chat has no row, so
 * nothing moves.
 */
export function revealChatInSidebar(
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
      useLeftPanelStore.getState().setThreadFilter("all");
    }
  }
  revealIn(tabId, list === "bots" ? "chats" : "threads", chatId);
}

/**
 * Reveals a skill's row in Skills, which Artifacts does not list. False for
 * an artifact that is not one of the task's skills.
 */
export function revealSkillInSidebar(
  handle: OpenEpicStoreHandle,
  tabId: string,
  artifactId: string,
): boolean {
  if (!isTaskSkill(handle.store.getState().artifacts, artifactId)) return false;
  revealIn(tabId, "skills", artifactId);
  return true;
}

function revealIn(tabId: string, panelId: LeftPanelId, nodeId: string): void {
  requestSidebarNodeReveal(tabId, nodeId);
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
}
