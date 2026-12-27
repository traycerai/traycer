import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import {
  placeChatTile,
  type ChatTileToOpen,
  taskChatPlaceNow,
} from "@/lib/canvas/tile-open/chat-open-gate";
import {
  afterChatOpens,
  dropWaitingChatOpen,
} from "@/lib/canvas/tile-open/chat-open-wait";
import { tileToSave } from "@/lib/canvas/tile-open/tile-to-save";
import { mayCloseTiles } from "@/lib/canvas/may-close-tiles";
import type {
  RequestedChatTile,
  RequestedTile,
} from "@/lib/canvas/tile-open/intent";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import type { ChatPublication } from "@/lib/chats/chat-publication";
import { readMobileTwoTilesFit } from "@/hooks/ui/use-mobile-layout-form";
import { displayTitle } from "@/lib/display-title";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  collectPanes,
  findPaneByRole,
  findPaneHoldingTile,
} from "@/stores/epics/canvas/tile-tree";
import { readEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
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

/** A thread as the row that opens it names it. */
export interface ThreadToOpen {
  readonly id: string;
  readonly title: string;
  readonly hostId: string | null;
  readonly userId: string | null;
}

/**
 * Open `thread` as a tab in the task's side pane, creating that pane when the
 * task has none. It opens as its row names it: by its id alone, the task may
 * hold another person's chat.
 *
 * No-op when the task has no open header tab, or its session is not live.
 * Does not activate a different header tab. `mobileTarget` is the phone's tile
 * to open it in instead ({@link openInMobileTile}).
 */
export function openThread(
  taskId: string,
  thread: ThreadToOpen,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const tile = taskChatTileRef({
    taskId,
    chatId: thread.id,
    name: thread.title.length === 0 ? NEW_THREAD_TITLE : thread.title,
    ownerHostId: thread.hostId,
    ownerUserId: thread.userId,
    sessionHostId: handle.hostId,
  });
  if (openInMobileTile(taskId, tile, mobileTarget)) return;
  openInSidePane(taskId, tile);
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
 * What a task's bot or thread opens as. A tab already open for it, live or its
 * published copy, is reused, so one chat never holds two tabs. Otherwise the
 * live chat, or its published copy when the owner is known to refuse the
 * task's store. An unreachable owner still opens live: reachability is a
 * mounted read, and the live tab shows the published copy itself for an owner
 * it cannot reach.
 */
export function taskChatTileRef(input: TaskChatOpen): RequestedChatTile {
  return {
    ...makeChatOpenTileRef({
      ...input,
      ownerIsUnreachable: false,
      ownerRefusesStore: readHostRefusesEpicStore(
        input.ownerHostId,
        input.taskId,
      ),
    }),
    openTabFirst: true,
  };
}

/**
 * Whether the chat opens with no message box to write in: its computer is known
 * to refuse the task's data, or {@link taskChatTileRef} opens its read-only
 * published copy.
 */
export function taskChatOpensReadOnly(
  input: Omit<TaskChatOpen, "name">,
): boolean {
  if (readHostRefusesEpicStore(input.ownerHostId, input.taskId)) return true;
  const asked = taskChatTileRef({ ...input, name: "" });
  const placement = taskChatPlaceNow(input.taskId, asked);
  return placement === null
    ? asked.asksCopy === true
    : placement.kind === "open-copy" || placement.kind === "new-copy";
}

/**
 * Sends the chat the caller has just opened as `asked` to `target`. The jump is
 * parked where the chat's tile reads its jumps: under its owner's host for a
 * live tile, the session host's and the copy's id for a published copy.
 */
export function jumpInOpenedTaskChat(
  taskId: string,
  asked: RequestedChatTile,
  target: ChatTranscriptJumpTarget,
): void {
  const jump = (): void => {
    const tile = taskChatPlaceNow(taskId, asked)?.tile ?? asked.node;
    useChatTranscriptJumpStore
      .getState()
      .requestJump(
        tile.hostId,
        isPublishedChatTileRef(tile) ? tile.chatId : tile.id,
        target,
      );
  };
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId === null) jump();
  else afterChatOpens(tabId, jump);
}

/**
 * Opens `tile` in the phone's tile `mobileTarget` names, and says whether it
 * did: only where two tiles fit, for a tile of `taskId` on screen. Otherwise
 * it opens nothing, and the caller opens `tile` in its own pane.
 */
export function openInMobileTile(
  taskId: string,
  tile: RequestedTile,
  mobileTarget: MobileTileOpenTarget | null,
): boolean {
  const tabs = useEpicCanvasStore.getState();
  if (
    mobileTarget === null ||
    tabs.activeTabId !== mobileTarget.tabId ||
    tabs.tabsById[mobileTarget.tabId]?.epicId !== taskId ||
    !readMobileTwoTilesFit()
  ) {
    return false;
  }
  openTileWithNavigation(
    {
      ...tile,
      target: { tabId: mobileTarget.tabId },
      gesture: "explicit",
      modifiers: null,
      placement: null,
      dedupe: true,
      source: "direct_ui",
    },
    readNestedFocusNavigation() ?? commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user", mobileTarget },
  );
  return true;
}

/**
 * The open gate's tile for a pane's own open, which reuses an open tab. `null`
 * while the open waits, to be run again by `reopen`.
 */
function tileToPlace(
  taskId: string,
  tabId: string,
  tile: RequestedTile,
  reopen: (tile: RequestedChatTile) => void,
): ChatTileToOpen | null {
  dropWaitingChatOpen(tabId);
  const requested = {
    ...tile,
    node: tileToSave(taskId, tile.node),
    chatOwnerUserId: tile.chatOwnerUserId ?? null,
  };
  return placeChatTile(
    { ...requested, tabId, fresh: false },
    (publication: ChatPublication) => reopen({ ...requested, publication }),
    true,
  );
}

/**
 * Open `tile` as a tab in the task's side pane, creating that pane when
 * the task has none. An id already open anywhere is focused where it is.
 *
 * No-op when the task has no open header tab. Does not activate a different
 * header tab. The route focus is written when a canvas navigator is mounted;
 * without one the canvas still updates and the route catches up from it
 * only while the URL has no nested focus of its own.
 */
export function openInSidePane(taskId: string, tile: RequestedTile): void {
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId !== null) openInSidePaneOf({ taskId, tabId }, tile);
}

/** A header tab of a task. An open that waits for an answer keeps the one it began in. */
interface TaskHeaderTab {
  readonly taskId: string;
  readonly tabId: string;
}

function openInSidePaneOf(header: TaskHeaderTab, tile: RequestedTile): void {
  const { taskId, tabId } = header;
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  // In side-by-side mode avoid creating a brand-new split pane when none
  // exists yet; an existing threads pane still accepts the tab without
  // mutating the tree structure.
  if (
    readEpicTabInTopLevelSplit(tabId) &&
    findPaneByRole(canvas?.root ?? null, "threads") === null
  ) {
    openTileWithNavigation(
      {
        ...tile,
        target: { tabId },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      readNestedFocusNavigation() ?? commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
    return;
  }
  const prepare = (): NestedFocusTarget | null => {
    const placed = tileToPlace(taskId, tabId, tile, (answered) =>
      openInSidePaneOf(header, answered),
    );
    return placeInTaskPane(tabId, placed, (node) =>
      store.prepareOpenSidePaneTileFocusTarget(tabId, node),
    );
  };
  const navigate = readNestedFocusNavigation();
  if (navigate === null) {
    prepare();
    return;
  }
  navigate(taskId, tabId, prepare, "user");
}

/**
 * Open `tile` as a tab in the task's bots pane, creating that pane on the
 * left when the task has none. An id already open anywhere is focused where
 * it is.
 *
 * No-op when the task has no open header tab. Does not activate a different
 * header tab.
 */
export function openInBotsPaneOnLeft(
  taskId: string,
  tile: RequestedTile,
): void {
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId !== null) openInBotsPaneOnLeftOf({ taskId, tabId }, tile);
}

function openInBotsPaneOnLeftOf(
  header: TaskHeaderTab,
  tile: RequestedTile,
): void {
  const { taskId, tabId } = header;
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  if (
    readEpicTabInTopLevelSplit(tabId) &&
    findPaneByRole(canvas?.root ?? null, "bots") === null
  ) {
    openTileWithNavigation(
      {
        ...tile,
        target: { tabId },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      readNestedFocusNavigation() ?? commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
    return;
  }
  const prepare = (): NestedFocusTarget | null => {
    const placed = tileToPlace(taskId, tabId, tile, (answered) =>
      openInBotsPaneOnLeftOf(header, answered),
    );
    return placeInTaskPane(tabId, placed, (node) =>
      store.prepareOpenBotsPaneTileFocusTarget(tabId, node),
    );
  };
  const navigate = readNestedFocusNavigation();
  if (navigate === null) {
    prepare();
    return;
  }
  navigate(taskId, tabId, prepare, "user");
}

/** A selected tab already has a pane. Keep its instance through focus. */
function placeInTaskPane(
  tabId: string,
  selected: ChatTileToOpen | null,
  place: (tile: EpicCanvasTileRef) => NestedFocusTarget | null,
): NestedFocusTarget | null {
  if (selected === null) return null;
  const { selectedInstanceId } = selected;
  let target: NestedFocusTarget | null;
  if (selectedInstanceId === null) {
    target = place(selected.tile);
  } else {
    const store = useEpicCanvasStore.getState();
    const pane = findPaneHoldingTile(
      store.canvasByTabId[tabId]?.root ?? null,
      selectedInstanceId,
    );
    if (pane === undefined) return null;
    target = store.prepareSetActiveTileTabFocusTarget(
      tabId,
      pane.id,
      selectedInstanceId,
    );
  }
  if (target?.tileInstanceId !== undefined)
    selected.onOpened?.(target.tileInstanceId);
  return target;
}

/**
 * Open `tile` as a tab in the task's bots pane, creating that pane on the
 * left when the task has none. An id already open anywhere is focused where
 * it is. Mints the task's view tab when it has none, and shows it when it is
 * closed.
 */
export function openInBotsPane(taskId: string, tile: RequestedTile): void {
  const tabId = useEpicCanvasStore
    .getState()
    .resolveTargetTabForEpic(taskId, undefined);
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const botsPane =
    canvas === undefined ? null : findPaneByRole(canvas.root, "bots");
  if (botsPane === null) {
    openInBotsPaneOnLeftOf({ taskId, tabId }, tile);
    return;
  }
  openTileWithNavigation(
    {
      ...tile,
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
  if (pane === undefined || !mayCloseTiles(tabId, [instanceId])) return;
  const prepare = (): NestedFocusTarget | null =>
    store.prepareCloseCanvasTabFocusTarget(tabId, pane.id, instanceId);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) {
    prepare();
    return;
  }
  navigate(taskId, tabId, prepare, "user");
}
