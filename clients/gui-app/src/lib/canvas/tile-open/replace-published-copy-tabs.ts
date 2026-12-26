import { v4 as uuidv4 } from "uuid";
import {
  findPaneTabForRef,
  type TileIdentity,
} from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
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
  const canvas = store.canvasByTabId[tabId];
  if (canvas === undefined) return null;
  let kept: PublishedChatTileRef | null = null;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (
        tile === undefined ||
        !isPublishedChatTileRef(tile) ||
        tile.chatId !== node.id ||
        tile.ownerHostId !== owner.hostId ||
        tile.ownerUserId !== owner.userId
      ) {
        continue;
      }
      store.replacePublishedChatTileInTab(tabId, pane.id, instanceId, {
        ...node,
        instanceId: uuidv4(),
      });
      const after = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (after?.tilesByInstanceId[instanceId] !== undefined) kept ??= tile;
    }
  }
  return kept;
}

/**
 * Whether opening `node`, a chat of `ownerUserId`, in the header tab `tabId`
 * lands on another owner's tab: a `node` that names no owner matches every
 * chat tab at its address, whoever's that is. `false` where the task has no
 * header tab or the chat's owner is not known.
 */
export function landsOnOtherOwnersTab(
  tabId: string | null,
  node: TileIdentity,
  ownerUserId: string | null,
): boolean {
  if (tabId === null || ownerUserId === null) return false;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return false;
  const held = findPaneTabForRef(canvas, node)?.ref;
  return (
    held?.type === "chat" &&
    held.ownerUserId !== undefined &&
    held.ownerUserId !== ownerUserId
  );
}

/**
 * The tile to open for `node`, a chat of `ownerUserId`, in the header tab
 * `tabId`: its published copy, read on `readingHostId`, where the chat itself
 * would land on another owner's tab ({@link landsOnOtherOwnersTab}). One
 * owner's tab holds a chat's address, and another owner's open leaves it as
 * it is.
 */
export function besideOtherOwnersTab(
  tabId: string | null,
  node: EpicCanvasTileRef,
  chat: {
    readonly taskId: string;
    readonly ownerUserId: string | null;
    readonly readingHostId: string;
  },
): EpicCanvasTileRef {
  const { taskId, ownerUserId, readingHostId } = chat;
  if (
    node.type !== "chat" ||
    ownerUserId === null ||
    !landsOnOtherOwnersTab(tabId, node, ownerUserId)
  )
    return node;
  return makePublishedChatTileRef({
    taskId,
    chatId: node.id,
    ownerUserId,
    ownerHostId: node.hostId,
    name: node.name,
    hostId: readingHostId,
  });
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
