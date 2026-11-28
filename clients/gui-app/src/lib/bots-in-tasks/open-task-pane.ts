import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const THREAD_TILE_NAME = "Thread";

/**
 * Open `chatId` as a tab in the task's side pane, creating that pane when
 * the task has none.
 *
 * The id does not have to be a thread: a child agent opens here too. The
 * tile is the live chat bound to the row's owner host, or to the session
 * host when the row has no owner, and the published copy when that owner is
 * known to refuse the epic store. An unreachable owner still opens live:
 * reachability is a mounted read, and the live tile shows the published copy
 * itself for an owner it cannot reach.
 *
 * No-op when the task has no open header tab, or its session is not live.
 * Does not activate a different header tab.
 */
export function openThread(taskId: string, chatId: string): void {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(taskId);
  if (tabId === null) return;
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const chats = handle.store.getState().chats.byId;
  const chat = Object.hasOwn(chats, chatId) ? chats[chatId] : undefined;
  const name =
    chat === undefined || chat.title.length === 0
      ? THREAD_TILE_NAME
      : chat.title;
  const ownerHostId = chat === undefined ? null : chat.hostId;
  openInSidePane(
    taskId,
    makeChatOpenTileRef({
      taskId,
      chatId,
      name,
      ownerHostId,
      ownerUserId: chat === undefined ? null : chat.userId,
      ownerIsUnreachable: false,
      ownerRefusesStore: readHostRefusesEpicStore(ownerHostId, taskId),
      sessionHostId: handle.hostId,
    }),
  );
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
