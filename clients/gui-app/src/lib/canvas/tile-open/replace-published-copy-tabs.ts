import { chatIdsForCanvasMatch } from "@/lib/chats/chat-open-tile-ref";
import { v4 as uuidv4 } from "uuid";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  sameChat,
  type EpicCanvasTileRef,
  type PublishedChatTileRef,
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
 * Only a chat whose owner is known takes over a copy, and only one of the same
 * chat, owner and host: a fork or another person's chat can share the id.
 */
export function replacePublishedCopyTabs(
  tabId: string,
  node: EpicCanvasTileRef,
): void {
  if (node.type !== "chat" || node.ownerUserId === undefined) return;
  replaceCopiesOf(tabId, node, {
    userId: node.ownerUserId,
    hostId: node.hostId,
  });
}

/**
 * {@link replacePublishedCopyTabs} for a chat of `ownerUserId` opened from its
 * row. The tile of a chat with nothing in Traycer cloud names no owner, so its
 * row does.
 *
 * Returns the copy that stays because the tab at the chat's address is another
 * owner's. The row opens that copy: its own ref would land on the other tab.
 */
export function replaceCopiesOfListedChat(
  tabId: string,
  node: EpicCanvasTileRef,
  ownerUserId: string,
): PublishedChatTileRef | null {
  if (node.type !== "chat") return null;
  return replaceCopiesOf(tabId, node, {
    userId: ownerUserId,
    hostId: node.hostId,
  });
}

function replaceCopiesOf(
  tabId: string,
  node: EpicCanvasTileRef,
  owner: { readonly userId: string; readonly hostId: string },
): PublishedChatTileRef | null {
  const store = useEpicCanvasStore.getState();
  const saved = store.canvasByTabId[tabId];
  if (saved === undefined) return null;
  const match = chatIdsForCanvasMatch({
    taskId: store.tabsById[tabId]?.epicId,
    canvas: saved,
    node,
    checkedOwner: owner.userId,
    state: store,
  });
  const { canvas } = match;
  let kept: PublishedChatTileRef | null = null;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (
        tile === undefined ||
        !isPublishedChatTileRef(tile) ||
        !sameChat(tile, { ...match.node, ownerUserId: owner.userId }) ||
        tile.ownerHostId !== owner.hostId
      ) {
        continue;
      }
      store.replacePublishedChatTileInTab(tabId, pane.id, instanceId, {
        ...match.node,
        instanceId: uuidv4(),
      });
      const after = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (after?.tilesByInstanceId[instanceId] !== undefined) kept ??= tile;
    }
  }
  return kept;
}

/**
 * Closes the published copies a saved layout holds beside the chat's own tab
 * in the header tab `tabId`. Nothing opens on a restore, and a copy that is
 * not the selected tab never renders to convert itself.
 *
 * Only a chat that names its owner counts: it reads its copy in Traycer cloud
 * itself, where one that names none may have nothing else to show.
 */
export function closeCopiesBesideTheirChat(tabId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return;
  for (const tile of Object.values(canvas.tilesByInstanceId)) {
    if (tile?.type === "chat" && tile.ownerUserId !== undefined)
      replacePublishedCopyTabs(tabId, tile);
  }
}
