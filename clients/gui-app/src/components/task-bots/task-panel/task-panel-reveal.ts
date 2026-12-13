import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  revealableTaskChat,
  taskPanelChatList,
  type PanelRowRef,
} from "@/components/task-bots/chat-rows";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  TILE_KIND_PUBLISHED_CHAT,
  TILE_KIND_SNAPSHOT_DIFF,
} from "@/stores/epics/canvas/tile-kinds";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { RailPanelId } from "@/lib/left-panel-ids";
import {
  isLeftPanelSwitchedOff,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  requestPanelChatReveal,
  requestSidebarNodeReveal,
} from "@/stores/epics/sidebar-node-reveal-store";
import {
  drawerPanelForTaskPanelView,
  useTaskPanelStore,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { recordedStarter } from "./task-bots-model";
import { startedByViewer } from "./task-thread-state";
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
  const chatId = revealedChatIdOf(tab);
  return chatId === null
    ? null
    : {
        kind: "chat",
        id: chatId,
        published: tab.type === TILE_KIND_PUBLISHED_CHAT,
      };
}

/**
 * Shows the list that has a row for a chat and asks it to reveal the row: a
 * bot in Bots, a thread in Threads, switching Threads to every thread when
 * the person did not start this one. Only a chat with such a row is
 * revealed ({@link revealableTaskChat}): no list has one for a worker, for a
 * thread nobody has written in, or for any thread while Threads is switched
 * off on the desktop.
 */
export function revealChatInTaskPanel(
  handle: OpenEpicStoreHandle,
  tabId: string,
  chatId: string,
): void {
  const state = handle.store.getState();
  const phone = isMobileViewport();
  // The menu offers a reveal only where a row is (`useTaskPanelHasRow`);
  // this holds the same line for any other caller.
  if (
    !revealableTaskChat(
      state,
      chatId,
      phone || !isLeftPanelSwitchedOff("threads"),
      (chat) => readChatPowers(handle, chat.id, chat.hostId) === "set-aside",
    )
  ) {
    return;
  }
  const list = taskPanelChatList(state, chatId);
  if (list !== "bots" && list !== "threads") return;
  if (list === "threads") {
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
  if (isMobileViewport()) {
    revealInDrawer(tabId, "skills", rowId);
    return true;
  }
  // The desktop column's Artifacts tree lists a skill's folder too, so a
  // Skills panel the person switched off leaves the reveal to it.
  if (isLeftPanelSwitchedOff("skills")) return false;
  revealOnRail(tabId, "skills", rowId);
  return true;
}

/**
 * Shows the panel first, then asks it to reveal the row: only the tab's
 * active panel serves a reveal, so the one being left cannot.
 */
function revealInDrawer(
  tabId: string,
  view: TaskPanelView,
  nodeId: string,
): void {
  const panelId = drawerPanelForTaskPanelView(view);
  useLeftPanelStore.getState().setActivePanelId(tabId, panelId);
  useLeftPanelStore.getState().setMainCollapsed(tabId, false);
  requestSidebarNodeReveal(tabId, nodeId);
}

function revealOnRail(
  tabId: string,
  panelId: RailPanelId,
  nodeId: string,
): void {
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
  requestSidebarNodeReveal(tabId, nodeId);
}
