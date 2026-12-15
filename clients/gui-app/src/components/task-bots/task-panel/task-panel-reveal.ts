import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  revealableTaskChat,
  taskPanelChatList,
  type PanelRowRef,
} from "@/components/task-bots/chat-rows";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { tileChatIdentity } from "@/components/task-bots/chat-authority";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  isLeftPanelSwitchedOff,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { requestPanelChatReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { recordedStarter } from "./task-bots-model";
import { startedByViewer } from "./task-thread-state";

/** The task panel row a tile's reveal lands on; null for any other tile. */
export function revealedPanelRowOf(tab: EpicCanvasTileRef): PanelRowRef | null {
  const identity = tileChatIdentity(tab);
  return identity === null
    ? null
    : {
        ...identity,
        kind: "chat",
        published: tab.type === TILE_KIND_PUBLISHED_CHAT,
      };
}

/**
 * Shows the list that has a row for a chat and asks it to reveal the row: a
 * bot in Bots, a thread in Threads, or under its bot in Bots while Threads is
 * switched off on the desktop, switching the list to All threads when the
 * person did not start this one. Only a chat with such a row is revealed
 * ({@link revealableTaskChat}): no list has one for a worker or for a thread
 * nobody has written in.
 */
export function revealChatInTaskPanel(
  handle: OpenEpicStoreHandle,
  tabId: string,
  row: PanelRowRef,
): void {
  if (row.published) return;
  const chatId = row.id;
  const state = handle.store.getState();
  const phone = isMobileViewport();
  // The menu offers a reveal only where a row is (`useTaskPanelHasRow`);
  // this holds the same line for any other caller.
  if (
    !revealableTaskChat(
      state,
      row,
      handle.hostId,
      (chat) => readChatPowers(handle, chat.id, chat.hostId) === "set-aside",
    )
  ) {
    return;
  }
  const chatList = taskPanelChatList(state, chatId);
  if (chatList !== "bots" && chatList !== "threads") return;
  const list =
    chatList === "threads" && !phone && isLeftPanelSwitchedOff("threads")
      ? "bots"
      : chatList;
  if (chatList === "threads") {
    const chat = state.chats.byId[chatId];
    const starterUserId = recordedStarter(
      state.chatRecordStarters,
      chat.userId,
      chat.id,
    );
    if (
      !startedByViewer(
        { starterUserId, ownedByViewer: chat.ownedByViewer },
        useThreadReadStore.getState().viewerId,
      )
    ) {
      useTaskPanelStore.getState().setThreadFilter(tabId, "all");
    }
  }
  if (phone) {
    useLeftPanelStore.getState().setActivePanelId(tabId, list);
    useLeftPanelStore.getState().setMainCollapsed(tabId, false);
  } else {
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, list);
  }
  requestPanelChatReveal(tabId, chatId, list);
}
