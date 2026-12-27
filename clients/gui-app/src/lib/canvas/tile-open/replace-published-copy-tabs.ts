import { v4 as uuidv4 } from "uuid";
import {
  isPublishedCopyOf,
  putChatInItsCopysTab,
} from "@/lib/canvas/tile-open/chat-open-gate";
import { noteCopyOpenedAgain } from "@/lib/canvas/tile-open/copy-opened-again";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicArtifactRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * Settles the chat's other tabs in the header tab `tabId` before an ordinary
 * open places `node`: the live chat takes its open copy's tab, and an open
 * copy asks once more whether it can turn live. `publishedChatId` is the
 * request's.
 */
export function settleChatTabs(
  tabId: string,
  node: EpicCanvasTileRef,
  publishedChatId: string | undefined,
): void {
  if (isPublishedChatTileRef(node)) noteCopyOpenedAgain(node.instanceId);
  else replacePublishedCopyTabs(tabId, node, publishedChatId);
}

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
function replacePublishedCopyTabs(
  tabId: string,
  node: EpicCanvasTileRef,
  publishedChatId: string | undefined,
): void {
  if (node.type !== "chat" || node.ownerUserId === undefined) return;
  replaceCopiesOf(tabId, node, {
    chatId: publishedChatId ?? node.id,
    userId: node.ownerUserId,
    hostId: node.hostId,
  });
}

/**
 * {@link replacePublishedCopyTabs} for a chat of `ownerUserId` opened from its
 * row. The tile of a chat with nothing in Traycer cloud names no owner, so its
 * row does.
 */
export function replaceCopiesOfListedChat(
  tabId: string,
  node: EpicCanvasTileRef,
  ownerUserId: string,
): void {
  if (node.type !== "chat") return;
  replaceCopiesOf(tabId, node, {
    chatId: node.id,
    userId: ownerUserId,
    hostId: node.hostId,
  });
}

function replaceCopiesOf(
  tabId: string,
  node: EpicArtifactRef,
  copied: {
    readonly chatId: string;
    readonly userId: string;
    readonly hostId: string;
  },
): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (!isPublishedCopyOf(tile, copied)) continue;
      putChatInItsCopysTab({
        tabId,
        paneId: pane.id,
        copyInstanceId: instanceId,
        chat: { ...node, instanceId: uuidv4() },
      });
    }
  }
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
      replacePublishedCopyTabs(tabId, tile, undefined);
  }
}
