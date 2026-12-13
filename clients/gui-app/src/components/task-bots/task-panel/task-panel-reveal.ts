import {
  taskPanelChatList,
  type PanelRowRef,
  type TaskPanelChatList,
} from "@/components/task-bots/chat-rows";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  TILE_KIND_PUBLISHED_CHAT,
  TILE_KIND_SNAPSHOT_DIFF,
} from "@/stores/epics/canvas/tile-kinds";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import {
  isLeftPanelSwitchedOff,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  requestLocalChatReveal,
  requestPanelChatReveal,
  requestSidebarNodeReveal,
} from "@/stores/epics/sidebar-node-reveal-store";
import {
  drawerPanelForTaskPanelView,
  railPanelForTaskPanelView,
  useTaskPanelStore,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { recordedStarter } from "./task-bots-model";
import { startedByViewer } from "./task-thread-state";
import { taskSkillRowId } from "./task-artifacts-model";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";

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
 * the person did not start this one, and an agent in Agents.
 *
 * On the desktop column Agents is the task's whole chat tree, so it also
 * takes any other chat, and a chat whose own panel the person switched off.
 * The phone's drawer has no such list: there a chat with no row moves
 * nothing.
 */
export function revealChatInTaskPanel(
  handle: OpenEpicStoreHandle,
  tabId: string,
  chatId: string,
): void {
  const state = handle.store.getState();
  const list = taskPanelChatList(state, chatId);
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
  if (isMobileViewport()) {
    if (list === null) return;
    if (list === "agents") showEveryWorker(tabId);
    revealInDrawer(tabId, list, chatId, true);
    return;
  }
  const panelId = railPanelForChatList(list);
  if (panelId === "chats") showEveryWorker(tabId);
  if (list !== null) {
    revealOnRail(tabId, panelId, chatId, true);
    return;
  }
  // Agents also draws another owner's chat with this id, if the cloud lists
  // one, as a row of its own: the reveal names the task's own row.
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
  requestReveal(tabId, chatId, true, panelId);
}

/**
 * A chat revealed in the Workers tree: the tree shows every bot with
 * "Working" off, so the chat's row is there whichever bot or filter was
 * picked, and stays so until the person picks again.
 */
function showEveryWorker(tabId: string): void {
  const view = useChatTreeViewStore.getState();
  view.pickBot(tabId, null);
  view.setWorking(tabId, false);
}

function railPanelForChatList(list: TaskPanelChatList): LeftPanelId {
  const view: TaskPanelView =
    list === "bots" || list === "threads" ? list : "agents";
  return railPanelForTaskPanelView(view, isLeftPanelSwitchedOff) ?? "chats";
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
    revealInDrawer(tabId, "skills", rowId, false);
    return true;
  }
  // The desktop column's Artifacts tree lists a skill's folder too, so a
  // Skills panel the person switched off leaves the reveal to it.
  if (isLeftPanelSwitchedOff("skills")) return false;
  revealOnRail(tabId, "skills", rowId, false);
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
  localChat: boolean,
): void {
  const panelId = drawerPanelForTaskPanelView(view);
  useLeftPanelStore.getState().setActivePanelId(tabId, panelId);
  useLeftPanelStore.getState().setMainCollapsed(tabId, false);
  requestReveal(tabId, nodeId, localChat, panelId);
}

function revealOnRail(
  tabId: string,
  panelId: LeftPanelId,
  nodeId: string,
  localChat: boolean,
): void {
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
  requestReveal(tabId, nodeId, localChat, panelId);
}

/**
 * A chat of the task's own is revealed as its own row, so another owner's
 * row with the same id, a teammate's worker, is never the one picked.
 */
function requestReveal(
  tabId: string,
  nodeId: string,
  localChat: boolean,
  panelId: LeftPanelId,
): void {
  if (localChat && (panelId === "bots" || panelId === "chats"))
    requestPanelChatReveal(tabId, nodeId, panelId);
  else if (localChat) requestLocalChatReveal(tabId, nodeId);
  else requestSidebarNodeReveal(tabId, nodeId);
}
