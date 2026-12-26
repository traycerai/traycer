import { v4 as uuidv4 } from "uuid";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * Swaps an open published copy of the chat `node` is about to open, in the
 * header tab `tabId`, for the chat itself, so one chat never holds two tabs.
 *
 * The two have different tile ids and hosts, so the opener's own dedup does
 * not match them. A saved layout can still hold a copy from when a chat whose
 * computer is out of reach opened as one. The swap keeps the pane, the slot
 * and the selection, and the open then lands on it.
 *
 * Only a chat that names its owner takes over a copy, and only one of the same
 * chat, owner and host: a fork or another person's chat can share the id.
 */
export function replacePublishedCopyTabs(
  tabId: string,
  node: EpicCanvasTileRef,
): void {
  if (node.type !== "chat" || node.ownerUserId === undefined) return;
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  if (canvas === undefined) return;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (
        tile === undefined ||
        !isPublishedChatTileRef(tile) ||
        tile.chatId !== node.id ||
        tile.ownerHostId !== node.hostId ||
        tile.ownerUserId !== node.ownerUserId
      ) {
        continue;
      }
      store.replacePublishedChatTileInTab(tabId, pane.id, instanceId, {
        ...node,
        instanceId: uuidv4(),
      });
    }
  }
}
