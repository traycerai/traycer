import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import {
  sameChatIdentity,
  taskChatIdentity,
  type ChatIdentity,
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
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  isMobileViewport,
  useIsMobileViewport,
} from "@/hooks/ui/use-mobile-viewport";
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
  CHAT_READ_WAIT_MS,
  chatLookupVerdict,
  ensureChatsHeld,
  subscribeChatLookupVerdicts,
} from "@/lib/chats/ensure-chats-held";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import {
  lastUserNestedFocusNavigationSeq,
  subscribeExplicitNestedFocusIntents,
} from "@/lib/nested-focus-navigation-intent";
import { taskChatRowOf, type TaskChatRow } from "./task-bots-model";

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
  bot: TaskChatRow,
  sessionHostId: string,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  if (bot.pendingMove) return;
  const node = taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
  });
  if (openInMobileTile(taskId, node, mobileTarget)) return;
  openInBotsPane(taskId, node);
}

/** A chat's drag (`chatRow`), as its payload names the chat. */
type DraggedTaskChat = Pick<
  EpicCanvasSidebarNodeDragData,
  "epicId" | "viewTabId" | "nodeId" | "hostId" | "ownerUserId" | "rowKind"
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
 * drag start: being moved, or for a task panel row archived, set aside, or no
 * longer a bot or thread of the task, all of which can change while the
 * pointer is down.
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
 * archived, not still being converted by its host (`pendingMove`, which
 * cannot be opened until the host is done), and not set aside.
 */
export function taskRowChatOpens(
  chat: { readonly archivedAt: number | null; readonly pendingMove: boolean },
  powers: ChatPowers,
): boolean {
  return (
    chat.archivedAt === null && !chat.pendingMove && powers !== "set-aside"
  );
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
  // A phone draws no column: the panel is a drawer over the task.
  if (isMobileViewport()) {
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
  const overrides = usePanelVisibilityOverrides();
  return (
    phone ||
    railPanelForTaskPanelView(
      view,
      (panelId) => overrides[panelId] === false,
    ) !== null
  );
}

/**
 * Opens an artifact beside the chat, in the task's side pane, ending a click
 * in the task still waiting on a chat's read.
 */
export function openTaskArtifact(
  epicId: string,
  artifact: Pick<ArtifactProjection, "id" | "kind" | "title">,
  sessionHostId: string,
): void {
  supersedeTaskChatRead(epicId);
  if (!isOpenableEpicNodeKind(artifact.kind)) return;
  openInSidePane(
    epicId,
    makeOpenableNodeRef({
      id: artifact.id,
      instanceId: uuidv4(),
      type: artifact.kind,
      name: displayTitle(artifact.title, artifact.kind),
      hostId: sessionHostId,
    }),
  );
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
  chat: TaskChatRow,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  openChatTile(
    taskId,
    taskChatTileRef({
      taskId,
      chatId: chat.id,
      name: displayTitle(chat.title, "agent"),
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
      sessionHostId,
    }),
    mobileTarget,
  );
}

/**
 * Opens a chat of the open task by what it is: a bot as its tab
 * ({@link openBotTab}); a thread, an agent or an artifact's chat as its own tab
 * beside its bot, in the task's side pane. On a phone where two tiles fit,
 * a press inside a tile of this task, on screen (`mobileTarget`, the other
 * tile), opens it in that other tile, so the tile pressed in keeps its place.
 * It never changes how another chat is shown. A chat the task does not hold
 * while it lists only unarchived chats is read by id, and opened once held
 * ({@link whenTaskChatRead}). Opens nothing while the task is not open, for a
 * chat it does not hold otherwise, for one whose kind is not settled yet, or
 * for a bot moving to another computer; says which it did. It ends a click in
 * the task still waiting on a read.
 */
export function openTaskChat(
  taskId: string,
  chatId: string,
  mobileTarget: MobileTileOpenTarget | null,
): boolean {
  supersedeTaskChatRead(taskId);
  return openOrReadTaskChat(taskId, chatId, () =>
    openHeldTaskChat(taskId, chatId, mobileTarget),
  );
}

/**
 * Opens the one chat `chat` names, as {@link openTaskChat} does: the chat the
 * task holds under its id only while it is that chat. Another owner's chat
 * under the same id, or a clone on another computer, opens nothing in its
 * place, also once a read by id brings it.
 */
export function openTaskChatAs(
  taskId: string,
  chat: ChatIdentity,
  mobileTarget: MobileTileOpenTarget | null,
): boolean {
  supersedeTaskChatRead(taskId);
  return openOrReadTaskChat(taskId, chat.id, () => {
    const handle = getOpenEpicRegistry().peek(taskId);
    if (handle === null) return "refused";
    const held = chatRow(handle.store.getState().chats.byId, chat.id);
    if (held === null) return "not-held";
    const heldIdentity = taskChatIdentity(
      held,
      getEpicSessionHandleHostId(handle),
    );
    return sameChatIdentity(heldIdentity, chat)
      ? openHeldTaskChat(taskId, chat.id, mobileTarget)
      : "refused";
  });
}

/**
 * Opens a chat of the open task with `open`, or, while the task does not hold
 * it, reads it by id and opens it once held ({@link whenTaskChatRead}).
 */
function openOrReadTaskChat(
  taskId: string,
  chatId: string,
  open: () => HeldTaskChatOpen,
): boolean {
  const opened = open();
  if (opened !== "not-held") return opened === "opened";
  return whenTaskChatRead(
    taskId,
    chatId,
    () => {
      const reopened = open();
      return reopened !== "not-held" && reopened !== "unsettled";
    },
    (refusal) => {
      if (refusal === "failed") {
        toast.error(CHAT_NOT_LOADED, { id: `task-chat-read:${taskId}` });
      }
    },
  );
}

const CHAT_NOT_LOADED = "Couldn't open the chat: it didn't load.";

/**
 * What opening a chat of the open task came to: `not-held` while the task
 * does not hold the chat, `unsettled` while its kind is not settled yet, and
 * `refused` when nothing opens otherwise.
 */
type HeldTaskChatOpen = "opened" | "not-held" | "unsettled" | "refused";

/**
 * Opens a chat the open task holds, as {@link openTaskChat} does, without
 * reading one it does not hold or ending a click waiting on a read.
 */
export function openHeldTaskChat(
  taskId: string,
  chatId: string,
  mobileTarget: MobileTileOpenTarget | null,
): HeldTaskChatOpen {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return "refused";
  const state = handle.store.getState();
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null) return "not-held";
  const role = taskChatRole(state, chatId);
  if (role === null) return "unsettled";
  if (role === "bot") {
    const bot = taskChatRowOf(chat, state.chatRecordStarters);
    if (bot.pendingMove) return "refused";
    openBotTab(taskId, bot, handle.hostId, null);
    return "opened";
  }
  const node = taskChatTileRef({
    taskId,
    chatId,
    name: chatTitleIn(role, chat.title),
    ownerHostId: chat.hostId,
    ownerUserId: chat.userId,
    sessionHostId: handle.hostId,
  });
  openChatTile(taskId, node, mobileTarget);
  return "opened";
}

/** Why a click waiting on a chat's read by id opens nothing. */
type TaskChatReadRefusal = "gone" | "notChat" | "failed";

/** The click in each task still waiting on a chat's read by id, by its end. */
const chatReadWaitByTask = new Map<string, () => void>();

/** Ends, without a word, the click in `taskId` still waiting on a read. */
function supersedeTaskChatRead(taskId: string): void {
  chatReadWaitByTask.get(taskId)?.();
}

/**
 * Where the person's focus is on the canvas: the header tab, its focused
 * pane, the tab that pane shows, and the tile a phone shows beside it.
 */
function canvasFocusKey(): string {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.activeTabId;
  if (tabId === null) return JSON.stringify([]);
  const layout = canvas.canvasByTabId[tabId];
  const paneId = layout?.activePaneId ?? null;
  const pane =
    layout === undefined || paneId === null
      ? null
      : findPaneById(layout.root, paneId);
  return JSON.stringify([
    tabId,
    paneId,
    pane?.activeTabId ?? null,
    canvas.mobileSecondaryTileByTabId[tabId]?.instanceId ?? null,
  ]);
}

/**
 * The active header tab's last tile choice or return to a request. Either can
 * happen while {@link canvasFocusKey} stays the same. A forgotten stamp reads
 * as zero, so only a strictly newer stamp supersedes the wait.
 */
function activeTabNavigationSeq(): number {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.activeTabId;
  if (tabId === null) return 0;
  const tabEpicId = canvas.tabsById[tabId]?.epicId ?? null;
  return tabEpicId === null
    ? 0
    : lastUserNestedFocusNavigationSeq(tabEpicId, tabId);
}

/**
 * Holds one click on a chat the open task does not hold while it lists only
 * its unarchived chats: reads the chat by id, and calls `attempt` whenever
 * the task's chats move until it says it has done what the click asked, as
 * once a child read before its parent has its kind. `refuse` is told why the
 * click opens nothing: the task has no chat of the id (`gone`), the id names
 * no chat (`notChat`), or the read failed or the chat did not open within
 * {@link CHAT_READ_WAIT_MS} (`failed`). The click ends without a word once
 * the person moves on: another open in the task, a tile choice, a return to
 * an earlier focus request, or another session of the task or viewer.
 * `false`, holding nothing, while the task lists every chat, is not open,
 * or has already said the chat cannot open.
 */
export function whenTaskChatRead(
  taskId: string,
  chatId: string,
  attempt: () => boolean,
  refuse: (refusal: TaskChatReadRefusal) => void,
): boolean {
  const registry = getOpenEpicRegistry();
  const handle = registry.peek(taskId);
  if (handle === null || handle.store.getState().chatListCoverage === "whole") {
    return false;
  }
  const verdict = chatLookupVerdict(handle.store, chatId);
  if (verdict !== "unknown" && verdict !== "held") return false;
  supersedeTaskChatRead(taskId);
  const focus = canvasFocusKey();
  const navigation = activeTabNavigationSeq();
  const viewer = currentViewerGeneration();
  const unsubscribes: Array<() => void> = [];
  let ended = false;
  let attempting = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    for (const unsubscribe of unsubscribes) unsubscribe();
    if (chatReadWaitByTask.get(taskId) === end) {
      chatReadWaitByTask.delete(taskId);
    }
  };
  const check = (): void => {
    if (ended || attempting) return;
    if (
      registry.peek(taskId) !== handle ||
      currentViewerGeneration() !== viewer ||
      canvasFocusKey() !== focus ||
      activeTabNavigationSeq() > navigation
    ) {
      end();
      return;
    }
    const now = chatLookupVerdict(handle.store, chatId);
    if (now === "gone" || now === "notChat" || now === "failed") {
      end();
      refuse(now);
      return;
    }
    if (now === "held") {
      attempting = true;
      const done = attempt();
      attempting = false;
      if (done) {
        end();
        return;
      }
    }
    ensureChatsHeld(handle.store, [chatId]);
  };
  const timer = setTimeout(() => {
    if (ended) return;
    end();
    refuse("failed");
  }, CHAT_READ_WAIT_MS);
  chatReadWaitByTask.set(taskId, end);
  unsubscribes.push(
    subscribeChatLookupVerdicts(handle.store, check),
    subscribeViewerGeneration(check),
    registry.subscribe(check),
    useEpicCanvasStore.subscribe(check),
    subscribeExplicitNestedFocusIntents(check),
  );
  check();
  return true;
}

/**
 * Opens a chat of the open task that its chat list names under another
 * person, as {@link openTaskChat} opens a thread: as its own tab in the
 * task's side pane, live or as its published copy. Opens nothing while the
 * task is not open; says which it did. It ends a click in the task still
 * waiting on a read.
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
  supersedeTaskChatRead(taskId);
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return false;
  const node = taskChatTileRef({
    taskId,
    chatId: chat.chatId,
    name: displayTitle(chat.name, "chat"),
    ownerHostId: chat.ownerHostId,
    ownerUserId: chat.ownerUserId,
    sessionHostId: handle.hostId,
  });
  openChatTile(taskId, node, mobileTarget);
  return true;
}

function openChatTile(
  taskId: string,
  node: EpicCanvasTileRef,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  if (openInMobileTile(taskId, node, mobileTarget)) return;
  openInSidePane(taskId, node);
}
