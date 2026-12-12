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
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import {
  railPanelForTaskPanelView,
  useTaskPanelStore,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import {
  isThreadFollowed,
  useThreadReadStore,
} from "@/stores/task-bots/thread-read-store";
import { taskSkillRowId } from "./task-artifacts-model";
import {
  chatTreeFrontAnchor,
  chatTreeFrontOf,
  localBotOfChat,
  shownTreeBot,
} from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { getEpicAgentActivity } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeSelectActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import {
  chatTreeViewOf,
  useChatTreeViewStore,
} from "@/stores/epics/chat-tree-view-store";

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
  return chatId === null ? null : { kind: "chat", id: chatId };
}

/**
 * Shows the list that has a row for a chat and asks it to reveal the row: a
 * bot in Bots, a thread in Threads, switching Threads to every thread when
 * the person does not follow this one, and an agent in Agents.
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
    if (
      !isThreadFollowed(useThreadReadStore.getState(), chat, chat.ownedByViewer)
    ) {
      useTaskPanelStore.getState().setThreadFilter(tabId, "all");
    }
  }
  if (isMobileViewport()) {
    if (list === null) return;
    if (list === "agents") widenWorkersFilter(handle, tabId, chatId);
    revealInDrawer(tabId, list, chatId);
    return;
  }
  const panelId = railPanelForChatList(list);
  if (panelId === "chats") widenWorkersFilter(handle, tabId, chatId);
  revealOnRail(tabId, panelId, chatId);
}

/**
 * Before the Workers tree reveals `chatId`, widens its filter as far as hides
 * the chat: "All bots" when the bot the tree shows is not the chat's, and
 * "Working" off when the chat is not working. The pick and what is in front
 * are read as the tree reads them (`shownTreeBot`), from the task's own tree;
 * when the chat in front is one only the cloud lists, the bot it belongs to
 * is not known here, so the filter widens to "All bots".
 */
function widenWorkersFilter(
  handle: OpenEpicStoreHandle,
  tabId: string,
  chatId: string,
): void {
  const state = handle.store.getState();
  const kindOf = (id: string) => chatTitleKindIn(state, id);
  const view = chatTreeViewOf(tabId);
  const front = chatTreeFrontOf(
    makeSelectActiveTileRef(tabId)(useEpicCanvasStore.getState()),
    (id) =>
      Object.hasOwn(state.chats.byId, id) ? state.chats.byId[id].userId : null,
  );
  const anchor = chatTreeFrontAnchor(front, state.tree, kindOf);
  const botKeys = new Set(
    state.chats.allIds.filter((id) => kindOf(id) === "bot"),
  );
  const shown =
    front?.kind !== "cloud" && botKeys.size > 1
      ? shownTreeBot({ pick: view.pick, anchor, frontBot: anchor, botKeys })
      : null;
  const hidden =
    front?.kind === "cloud" ||
    (shown !== null &&
      (chatId === shown ||
        localBotOfChat(state.tree, kindOf, chatId) !== shown));
  const store = useChatTreeViewStore.getState();
  if (hidden) store.pickBot(tabId, { bot: null, anchor });
  if (
    view.working &&
    !getEpicAgentActivity(handle.epicId).working.has(chatId)
  ) {
    store.setWorking(tabId, false);
  }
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
    revealInDrawer(tabId, "skills", rowId);
    return true;
  }
  // The desktop column's Artifacts tree lists a skill's folder too, so a
  // Skills panel the person switched off leaves the reveal to it.
  if (isLeftPanelSwitchedOff("skills")) return false;
  revealOnRail(tabId, "skills", rowId);
  return true;
}

function revealInDrawer(
  tabId: string,
  view: TaskPanelView,
  nodeId: string,
): void {
  requestSidebarNodeReveal(tabId, nodeId);
  useTaskPanelStore.getState().showView(tabId, view);
  useLeftPanelStore.getState().setMainCollapsed(tabId, false);
}

function revealOnRail(
  tabId: string,
  panelId: LeftPanelId,
  nodeId: string,
): void {
  requestSidebarNodeReveal(tabId, nodeId);
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
}
