import { v4 as uuidv4 } from "uuid";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import {
  sameChatIdentity,
  taskChatIdentity,
} from "@/components/task-bots/chat-authority";
import {
  chatRow,
  taskChatRole,
  taskPanelChatList,
} from "@/components/task-bots/chat-rows";
import { openInSidePane, type TaskChatRole } from "@/lib/bots-in-tasks";
import {
  openInBotsPane,
  openInMobileTile,
  taskChatDropTileRef,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import type { RequestedTile } from "@/lib/canvas/tile-open/intent";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useFocusedTabInTopLevelSplit,
  usesModalTaskPanel,
} from "@/stores/tabs/tab-split-mode";
import { usePanelVisibilityOverrides } from "@/lib/layout/rail-view";
import type { EpicCanvasSidebarNodeDragData } from "@/components/epic-canvas/dnd/dnd";
import { displayTitle } from "@/lib/display-title";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import {
  isLeftPanelSwitchedOff,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  drawerPanelForTaskPanelView,
  railPanelForTaskPanelView,
  useTaskPanelStore,
  type TaskPanelView,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import {
  taskChatRowOf,
  type OpenedChatRow,
  type TaskChatRow,
} from "./task-bots-model";

/**
 * Opens a bot's chat as its tab in the task: focused where it already is,
 * live or as its published copy, else added to the task's bots pane (made on
 * the left when the task has none), as the published copy when the bot's
 * computer is known to refuse the task's store. Mints the task's view tab
 * when it has none. The chat marks itself seen once it shows.
 *
 * Opens nothing for a terminal agent the host is still converting into a
 * chat, as the task's chat list leaves its row unopenable. `mobileTarget` is
 * the phone's tile to open it in instead of that pane.
 */
export function openBotTab(
  taskId: string,
  bot: OpenedChatRow,
  sessionHostId: string,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  if (bot.pendingMove) return;
  const tile = taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
    publishedChatId: bot.publishedChatId,
  });
  if (openInMobileTile(taskId, tile, mobileTarget)) return;
  openInBotsPane(taskId, tile);
}

/** A chat's drag (`chatRow`), as its payload names the chat. */
type DraggedTaskChat = Pick<
  EpicCanvasSidebarNodeDragData,
  | "epicId"
  | "viewTabId"
  | "nodeId"
  | "hostId"
  | "ownerUserId"
  | "publishedChatId"
  | "rowKind"
>;

/**
 * The tile a chat's drag stands for, as its drag chip draws it: see
 * {@link droppedTaskChatTileRef}, without the check that the chat still opens
 * (a mention-only row's chip draws it too).
 *
 * `null` when the task is closed, the chat is gone, or another chat now holds
 * its id (`sameChatIdentity`, as a drop on a message box asks).
 */
export function draggedTaskChatTileRef(
  dragged: DraggedTaskChat,
): EpicCanvasTileRef | null {
  const live = liveDraggedChat(dragged);
  return live === null ? null : dropTileRef(dragged, live);
}

/**
 * The tile a drop of a chat opens on the canvas or the header strip, read at
 * the drop: the one a click on it opens ({@link openTaskChat}, and for a task
 * panel row {@link openBotTab} or `openThread`), its published copy when its
 * computer refuses the task's store, or its tab already open in the drag's
 * view, as a fresh instance (`taskChatDropTileRef`).
 *
 * `null`, and the layout is left alone, when the chat is not the dragged one
 * any more ({@link draggedTaskChatTileRef}) or no longer opens as it did at
 * drag start: being moved, or for a task panel row set aside, or no longer a
 * bot or thread of the task, all of which can change while the pointer is
 * down.
 */
export function droppedTaskChatTileRef(
  dragged: DraggedTaskChat,
): EpicCanvasTileRef | null {
  const live = liveDraggedChat(dragged);
  if (live === null) return null;
  const opens =
    dragged.rowKind === null
      ? taskChatRole(live.state, live.chat.id) !== null
      : draggedRowOpens(live);
  return opens ? dropTileRef(dragged, live) : null;
}

function draggedRowOpens({ handle, state, chat }: LiveDraggedChat): boolean {
  const list = taskPanelChatList(state, chat.id);
  return (
    (list === "bots" || list === "threads") &&
    taskRowChatOpens(chat, readChatPowers(handle, chat.id, chat.hostId))
  );
}

/** An artifact's chat has no bot, so it keeps the general "Untitled agent". */
function chatTitleIn(role: TaskChatRole, title: string): string {
  return displayTitle(title, role === "artifact-chat" ? "chat" : role);
}

/**
 * Whether a task panel row's chat opens, with the powers its row reads: not
 * still being converted by its host (`pendingMove`, which cannot be opened
 * until the host is done), and not set aside. An archived chat opens: it is
 * read as it is, and a message sent to it unarchives it.
 */
export function taskRowChatOpens(
  chat: { readonly pendingMove: boolean },
  powers: ChatPowers,
): boolean {
  return !chat.pendingMove && powers !== "set-aside";
}

interface LiveDraggedChat {
  readonly handle: OpenEpicStoreHandle;
  readonly state: OpenEpicState;
  readonly chat: ChatProjection;
}

function liveDraggedChat(dragged: DraggedTaskChat): LiveDraggedChat | null {
  const handle = getOpenEpicRegistry().peek(dragged.epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, dragged.nodeId)) return null;
  const chat = chats[dragged.nodeId];
  const live = taskChatIdentity(chat, getEpicSessionHandleHostId(handle));
  const row = {
    id: dragged.nodeId,
    hostId: dragged.hostId,
    userId: dragged.ownerUserId,
  };
  return sameChatIdentity(row, live) ? { handle, state, chat } : null;
}

function dropTileRef(
  dragged: DraggedTaskChat,
  live: LiveDraggedChat,
): EpicCanvasTileRef {
  // A bot its host is still moving has no role yet; its row drags all the
  // same, to a message box only.
  const role = taskChatRole(live.state, live.chat.id) ?? "bot";
  return taskChatDropTileRef({
    taskId: dragged.epicId,
    viewTabId: dragged.viewTabId,
    chatId: live.chat.id,
    name: chatTitleIn(role, live.chat.title),
    ownerHostId: live.chat.hostId,
    ownerUserId: live.chat.userId,
    sessionHostId: live.handle.hostId,
    publishedChatId: dragged.publishedChatId,
  });
}

/**
 * {@link openBotTab}, with `text` added to the end of the bot's message box
 * for the person to finish and send.
 */
export function openBotWithDraft(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
  text: string,
): void {
  const address = { epicId: taskId, chatId: bot.id };
  const current = readComposerDraftSnapshot(address);
  // A null selection puts the caret at the end of the new content.
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      appendBlocks(current.content, [
        { type: "paragraph", content: [{ type: "text", text }] },
      ]),
      null,
    );
  openBotTab(taskId, bot, sessionHostId, null);
}

/**
 * Shows `view` in the task's panel, opening the panel, with Bots' threads
 * filter set to `threadFilter` when it is not null. The desktop column opens the rail panel
 * that shows it (`railPanelForTaskPanelView`), or only opens when the person
 * switched every such panel off, which hides the controls that call this
 * (`useTaskPanelViewReachable`); the phone's drawer shows the view.
 */
export function showTaskPanel(
  taskId: string,
  view: TaskPanelView,
  threadFilter: TaskThreadFilter | null,
): void {
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId === null) {
    useTaskPanelStore.getState().requestView(taskId, { view, threadFilter });
    return;
  }
  if (threadFilter !== null) {
    useTaskPanelStore.getState().setThreadFilter(tabId, threadFilter);
  }
  // Mobile and side-by-side tasks draw no inline column: the panel is a modal
  // drawer in front of the task.
  if (usesModalTaskPanel(tabId)) {
    useLeftPanelStore
      .getState()
      .setActivePanelId(tabId, drawerPanelForTaskPanelView(view));
    useLeftPanelStore.getState().setMainCollapsed(tabId, false);
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
    return;
  }
  const panelId = railPanelForTaskPanelView(view, isLeftPanelSwitchedOff);
  if (panelId === null) {
    useLeftPanelStore.getState().setMainCollapsed(tabId, false);
    return;
  }
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
}

/**
 * Shows Bots for the person's threads (the task card's Threads row): the list
 * itself, so a query left in Bots' search box, whose results would stand in
 * for the list, is cleared. The threads filter stays as the person set it.
 */
export function showTaskPanelThreads(taskId: string): void {
  showTaskPanel(taskId, "bots", null);
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId !== null) useTaskPanelStore.getState().clearSearch(tabId);
}

/**
 * Whether a control that opens `view` has somewhere to land: always in the
 * phone's drawer, which offers every view, and on desktop while one of the
 * rail panels that show it is not switched off.
 */
export function useTaskPanelViewReachable(view: TaskPanelView): boolean {
  const phone = useIsMobileViewport();
  const inSideBySide = useFocusedTabInTopLevelSplit();
  const overrides = usePanelVisibilityOverrides();
  return (
    phone ||
    inSideBySide ||
    railPanelForTaskPanelView(
      view,
      (panelId) => overrides[panelId] === false,
    ) !== null
  );
}

/** Opens an artifact beside the chat, in the task's side pane. */
export function openTaskArtifact(
  epicId: string,
  artifact: Pick<ArtifactProjection, "id" | "kind" | "title">,
  sessionHostId: string,
): void {
  if (!isOpenableEpicNodeKind(artifact.kind)) return;
  openInSidePane(epicId, {
    node: makeOpenableNodeRef({
      id: artifact.id,
      instanceId: uuidv4(),
      type: artifact.kind,
      name: displayTitle(artifact.title, artifact.kind),
      hostId: sessionHostId,
    }),
  });
}

/**
 * Opens an agent's chat beside its bot, in the task's side pane, as a
 * thread's or an artifact's row opens: a tab already open for it is focused,
 * and a task with no side pane gets one. Its tile keeps an agent's chat
 * closed to people. `mobileTarget` is the phone's tile to open it in instead.
 */
export function openAgentChat(
  taskId: string,
  sessionHostId: string,
  chat: OpenedChatRow,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  const tile = taskChatTileRef({
    taskId,
    chatId: chat.id,
    name: displayTitle(chat.title, "agent"),
    ownerHostId: chat.hostId,
    ownerUserId: chat.userId,
    sessionHostId,
    publishedChatId: chat.publishedChatId,
  });
  openChatTile(taskId, tile, mobileTarget);
}

/**
 * Opens a chat of the open task by what it is: a bot as its tab
 * ({@link openBotTab}); a thread, an agent or an artifact's chat as its own tab
 * beside its bot, in the task's side pane. On a phone where two tiles fit,
 * a press inside a tile of this task, on screen (`mobileTarget`, the other
 * tile), opens it in that other tile, so the tile pressed in keeps its place.
 * It never changes how another chat is shown. Opens nothing while the task is
 * not open, for a chat it does not hold, for one whose kind is not settled
 * yet, or for a bot moving to another computer; says which it did.
 */
export function openTaskChat(
  taskId: string,
  chatId: string,
  mobileTarget: MobileTileOpenTarget | null,
): boolean {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return false;
  const state = handle.store.getState();
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null) return false;
  const address = { id: chatId, hostId: chat.hostId ?? handle.hostId };
  return openTaskChatRow(
    taskId,
    { ...chat, userId: recordedChatOwner(state, address) },
    mobileTarget,
  );
}

/** {@link openTaskChat} for a row of the chat, which says whose it is. */
export function openTaskChatRow(
  taskId: string,
  chat: ChatProjection,
  mobileTarget: MobileTileOpenTarget | null,
): boolean {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return false;
  const state = handle.store.getState();
  const role = taskChatRole(state, chat.id);
  if (role === null) return false;
  if (role === "bot") {
    const bot = taskChatRowOf(chat, state.chatRecordStarters);
    openBotTab(taskId, bot, handle.hostId, null);
    return true;
  }
  const tile = taskChatTileRef({
    taskId,
    chatId: chat.id,
    name: chatTitleIn(role, chat.title),
    ownerHostId: chat.hostId,
    ownerUserId: chat.userId,
    sessionHostId: handle.hostId,
  });
  openChatTile(taskId, tile, mobileTarget);
  return true;
}

/**
 * Opens a chat of the open task that its chat list names under another
 * person, as {@link openTaskChat} opens a thread: as its own tab in the
 * task's side pane, live or as its published copy. Opens nothing while the
 * task is not open; says which it did.
 */
export function openListedTaskChat(
  taskId: string,
  chat: {
    readonly chatId: string;
    readonly name: string;
    readonly ownerHostId: string | null;
    readonly ownerUserId: string | null;
  },
  mobileTarget: MobileTileOpenTarget | null,
): boolean {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return false;
  const tile = taskChatTileRef({
    taskId,
    chatId: chat.chatId,
    name: displayTitle(chat.name, "chat"),
    ownerHostId: chat.ownerHostId,
    ownerUserId: chat.ownerUserId,
    sessionHostId: handle.hostId,
  });
  openChatTile(taskId, tile, mobileTarget);
  return true;
}

function openChatTile(
  taskId: string,
  tile: RequestedTile,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  if (openInMobileTile(taskId, tile, mobileTarget)) return;
  openInSidePane(taskId, tile);
}
