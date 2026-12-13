import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import {
  chatOpensPublishedCopy,
  makeChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { displayTitle } from "@/lib/display-title";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/** What a thread is called until a message names it. */
export const NEW_THREAD_TITLE = displayTitle("", "thread");

/** A task's bot or thread, as a tab is opened for it. */
export interface TaskChatOpen {
  readonly taskId: string;
  readonly chatId: string;
  readonly name: string;
  /** The chat's owner host, or `null` for a row that names none. */
  readonly ownerHostId: string | null;
  readonly ownerUserId: string | null;
  readonly sessionHostId: string;
}

/**
 * Open the thread `chatId` as a tab in the task's side pane, creating that
 * pane when the task has none.
 *
 * No-op when the task has no open header tab, or its session is not live.
 * Does not activate a different header tab.
 */
export function openThread(taskId: string, chatId: string): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const chats = handle.store.getState().chats.byId;
  const chat = Object.hasOwn(chats, chatId) ? chats[chatId] : undefined;
  openInSidePane(
    taskId,
    taskChatTileRef({
      taskId,
      chatId,
      name:
        chat === undefined || chat.title.length === 0
          ? NEW_THREAD_TITLE
          : chat.title,
      ownerHostId: chat === undefined ? null : chat.hostId,
      ownerUserId: chat === undefined ? null : chat.userId,
      sessionHostId: handle.hostId,
    }),
  );
}

/** How long a created thread is waited on to reach the task's rows. */
const CREATED_THREAD_WAIT_MS = 30_000;

/**
 * Open a thread this client has just created, from the create's own answer,
 * once the thread is among the task's rows: the task closes a tab whose chat
 * it does not hold, so a tab opened before the row arrives is closed at once.
 * The tab is still made from the create's answer, not from the row, which
 * would bind it to the task's host for life instead of the bot's. A thread
 * whose row has not arrived within {@link CREATED_THREAD_WAIT_MS} is not
 * opened. With no session for the task it opens at once, as before.
 */
export function openCreatedThread(created: TaskChatOpen): void {
  const open = (): void => {
    openInSidePane(
      created.taskId,
      taskChatTileRef({
        ...created,
        name: created.name.length === 0 ? NEW_THREAD_TITLE : created.name,
      }),
    );
  };
  const registry = getOpenEpicRegistry();
  const projected = (): boolean | null => {
    const handle = registry.peek(created.taskId);
    if (handle === null) return null;
    return Object.hasOwn(handle.store.getState().chats.byId, created.chatId);
  };
  if (projected() !== false) {
    open();
    return;
  }
  let done = false;
  let unsubscribe = (): void => undefined;
  const timeoutId = window.setTimeout(() => {
    done = true;
    unsubscribe();
  }, CREATED_THREAD_WAIT_MS);
  // The session that replaces this one in place can be the one the row
  // reaches.
  unsubscribe = subscribeToRegisteredEpics(registry, [created.taskId], () => {
    if (done || projected() !== true) return;
    done = true;
    unsubscribe();
    window.clearTimeout(timeoutId);
    open();
  });
}

/**
 * The tab a task's bot or thread opens as. A tab already open for the same
 * chat and owner, live or its published copy, is reused, so one chat never
 * holds two tabs. Otherwise the live chat, or its published copy when the
 * owner is known to refuse the task's store. An unreachable owner still opens
 * live: reachability is a mounted read, and the live tab shows the published
 * copy itself for an owner it cannot reach.
 */
export function taskChatTileRef(input: TaskChatOpen): EpicCanvasTileRef {
  return (
    openTabOfChat(input) ??
    makeChatOpenTileRef({
      ...input,
      ownerIsUnreachable: false,
      ownerRefusesStore: readHostRefusesEpicStore(
        input.ownerHostId,
        input.taskId,
      ),
    })
  );
}

/**
 * Whether {@link taskChatTileRef} opens the chat as its read-only published
 * copy, decided the same way and without minting a tile: the tab already
 * open for it, or the owner known to refuse the task's store.
 */
export function taskChatOpensPublishedCopy(
  input: Omit<TaskChatOpen, "name">,
): boolean {
  const open = openTabOfChat(input);
  if (open !== null) return isPublishedChatTileRef(open);
  return chatOpensPublishedCopy({
    isChat: true,
    ownerHostId: input.ownerHostId,
    ownerUserId: input.ownerUserId,
    ownerIsUnreachable: false,
    ownerRefusesStore: readHostRefusesEpicStore(
      input.ownerHostId,
      input.taskId,
    ),
  });
}

function openTabOfChat(
  input: Omit<TaskChatOpen, "name">,
): EpicCanvasTileRef | null {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(input.taskId);
  if (tabId === null) return null;
  const canvas = store.canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const ownerHostId = input.ownerHostId ?? input.sessionHostId;
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref !== undefined && isTabOfChat(ref, input.chatId, ownerHostId)) {
      return ref;
    }
  }
  return null;
}

function isTabOfChat(
  ref: EpicCanvasTileRef,
  chatId: string,
  ownerHostId: string,
): boolean {
  if (isPublishedChatTileRef(ref)) {
    return ref.chatId === chatId && ref.ownerHostId === ownerHostId;
  }
  return ref.type === "chat" && ref.id === chatId && ref.hostId === ownerHostId;
}

/**
 * Open `node` as a tab in the task's side pane, creating that pane when
 * the task has none. An id already open anywhere is focused where it is.
 *
 * No-op when the task has no open header tab. Does not activate a different
 * header tab. The route focus is written when a canvas navigator is mounted;
 * without one the canvas still updates and the route catches up from it
 * only while the URL has no nested focus of its own.
 */
export function openInSidePane(taskId: string, node: EpicCanvasTileRef): void {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(taskId);
  if (tabId === null) return;
  const prepare = (): NestedFocusTarget | null =>
    store.prepareOpenSidePaneTileFocusTarget(tabId, node);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) {
    prepare();
    return;
  }
  navigate(taskId, tabId, prepare, "user");
}

/**
 * Open `node` as a tab in the task's bots pane, creating that pane on the
 * left when the task has none. An id already open anywhere is focused where
 * it is.
 *
 * No-op when the task has no open header tab. Does not activate a different
 * header tab.
 */
export function openInBotsPaneOnLeft(
  taskId: string,
  node: EpicCanvasTileRef,
): void {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(taskId);
  if (tabId === null) return;
  const prepare = (): NestedFocusTarget | null =>
    store.prepareOpenBotsPaneTileFocusTarget(tabId, node);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) {
    prepare();
    return;
  }
  navigate(taskId, tabId, prepare, "user");
}

/**
 * Open `node` as a tab in the task's bots pane, creating that pane on the
 * left when the task has none. An id already open anywhere is focused where
 * it is. Mints the task's view tab when it has none, and shows it when it is
 * closed.
 */
export function openInBotsPane(taskId: string, node: EpicCanvasTileRef): void {
  const tabId = useEpicCanvasStore
    .getState()
    .resolveTargetTabForEpic(taskId, undefined);
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const botsPane =
    canvas === undefined ? null : findPaneByRole(canvas.root, "bots");
  if (botsPane === null) {
    openInBotsPaneOnLeft(taskId, node);
    return;
  }
  openTileWithNavigation(
    {
      node,
      target: { tabId },
      gesture: "explicit",
      modifiers: null,
      placement: { kind: "tab", paneId: botsPane.id, index: null },
      dedupe: true,
      source: "direct_ui",
    },
    readNestedFocusNavigation() ?? commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

/**
 * Close the tile `instanceId` of the task's header tab `tabId`, as its tab's
 * close button does. No-op when that tile is not open there.
 */
export function closeTaskTile(
  taskId: string,
  tabId: string,
  instanceId: string,
): void {
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  if (canvas === undefined) return;
  const pane = collectPanes(canvas.root).find((candidate) =>
    candidate.tabInstanceIds.includes(instanceId),
  );
  if (pane === undefined) return;
  const prepare = (): NestedFocusTarget | null =>
    store.prepareCloseCanvasTabFocusTarget(tabId, pane.id, instanceId);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) {
    prepare();
    return;
  }
  navigate(taskId, tabId, prepare, "user");
}
