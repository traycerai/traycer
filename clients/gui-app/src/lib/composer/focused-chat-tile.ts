import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  collectPanes,
  findPaneById,
  resolveActivePaneTab,
} from "@/stores/epics/canvas/tile-tree";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * The chat tile this window shows with focus: the focused header tab, when it
 * is a task, and that task view's focused pane's tab, when it is a chat.
 * `null` for any other surface. Read from the window's own tab and canvas
 * stores, so it is known from the restored layout before any host answers.
 */
export function focusedChatTile(): StartupChatTile | null {
  const ref = selectHostFocusedRef(useTabsStore.getState());
  if (ref === null || ref.kind !== "epic") return null;
  const canvasState = useEpicCanvasStore.getState();
  const tab = canvasState.tabsById[ref.id];
  const canvas = canvasState.canvasByTabId[ref.id];
  if (tab === undefined || canvas === undefined) return null;
  const pane =
    (canvas.activePaneId === null
      ? null
      : findPaneById(canvas.root, canvas.activePaneId)) ??
    collectPanes(canvas.root).at(0) ??
    null;
  if (pane === null) return null;
  const instanceId = resolveActivePaneTab(
    pane.activeTabId,
    pane.tabInstanceIds,
  );
  if (instanceId === null) return null;
  const tile = canvas.tilesByInstanceId[instanceId];
  if (tile === undefined || tile.type !== "chat") return null;
  return {
    epicId: tab.epicId,
    chatId: tile.id,
    viewTabId: ref.id,
    tileInstanceId: instanceId,
  };
}

/**
 * The chat tile a window restored as its route `route`: the focused chat
 * tile, when the route opens the focused task tab. A restored draft or any
 * other route opens no chat.
 */
export function restoredChatTile(route: string): StartupChatTile | null {
  const ref = selectHostFocusedRef(useTabsStore.getState());
  if (ref === null || ref.kind !== "epic") return null;
  const match = /^\/epics\/[^/?#]+\/([^/?#]+)\/?(?:[?#]|$)/.exec(route);
  if (match === null || decodedSegment(match[1]) !== ref.id) return null;
  return focusedChatTile();
}

function decodedSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}
