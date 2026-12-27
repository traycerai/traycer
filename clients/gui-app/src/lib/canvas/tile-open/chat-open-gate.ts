import {
  chatTabStanding,
  type ChatTabStanding,
} from "@/lib/chats/known-chat-tile-owner";
import type { RequestedTile } from "@/lib/canvas/tile-open/intent";
import {
  listedChatOwner,
  recordedChatOwner,
  type ChatAddress,
} from "@/lib/canvas/tile-open/listed-chat-owner";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { findPaneTabForRef } from "@/stores/epics/canvas/actions";
import { issueCopyReplacement } from "@/stores/epics/canvas/copy-replacement";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  isPublishedChatTileRef,
  type EpicArtifactRef,
  type EpicCanvasTileRef,
  type PublishedChatTileRef,
} from "@/stores/epics/canvas/types";

type ChatOpening = RequestedTile & {
  /** The header tab it opens in, or `null` for a task that has none. */
  readonly tabId: string | null;
  /** Asked as a second view of the chat (`dedupe` off, a middle-click). */
  readonly fresh: boolean;
};

/**
 * The tile to open for `node`. Every open of a chat asks it before the canvas
 * looks for a tab that is already open: a chat with nothing in Traycer cloud
 * names no owner, and the canvas matches it to any tab at its address,
 * whoever's that is.
 *
 * - The chat's owner's own tab is open: that tab.
 * - Else another owner's tab is: the chat's published copy. One owner's tab
 *   holds an address, and another owner's chat opens beside it read-only. The
 *   copy is the one under the id the chat is published under, where the request
 *   says that is another than its own.
 * - Else `node` as it is, and also where the owner or the task's session is
 *   not known.
 *
 * A `node` that is a published copy stays that copy, whatever is open: its
 * opener could not reach the chat's computer, and the copy is the tab that can
 * be read. A live tab comes first only for an opener that asks for one.
 *
 * Whose a tab is: {@link chatTabStanding}. One that names one owner and shows
 * another's chat is another owner's to both, and each gets the copy.
 *
 * A fresh open is never turned into a focus: one owner may hold two live tabs
 * at an address. Beside another owner's tab it is the copy, as any open is.
 *
 * Asking again with the answer gives the same answer.
 */
export function chatTileToOpen(opening: ChatOpening): EpicCanvasTileRef {
  const { tabId, node, fresh } = opening;
  if (tabId === null || node.type !== "chat") return node;
  const { tabsById } = useEpicCanvasStore.getState();
  const taskId = tabsById[tabId]?.epicId;
  if (taskId === undefined) return node;
  const session = getOpenEpicRegistry().peek(taskId);
  if (session === null) return node;
  const ownerUserId =
    node.ownerUserId ??
    opening.chatOwnerUserId ??
    recordedChatOwner(session.store.getState(), node);
  if (ownerUserId === null) return node;
  const own = fresh ? null : ownTabAt(tabId, node, ownerUserId);
  if (own !== null) return own;
  if (!otherOwnersTabAt(tabId, node, ownerUserId)) return node;
  const chatId = opening.publishedChatId ?? node.id;
  const chat = { chatId, hostId: node.hostId, userId: ownerUserId };
  const openCopy = fresh
    ? undefined
    : tilesOf(tabId).find((tile) => isPublishedCopyOf(tile, chat));
  if (openCopy !== undefined) return openCopy;
  return makePublishedChatTileRef({
    taskId,
    chatId,
    ownerUserId,
    ownerHostId: node.hostId,
    name: node.name,
    hostId: session.hostId,
  });
}

/**
 * Whether {@link chatTileToOpen} opens the chat of `ownerUserId` as its copy
 * because another owner's tab holds its address, for a caller that opens
 * nothing.
 */
export function otherOwnerHoldsAddress(
  tabId: string | null,
  chat: ChatAddress,
  ownerUserId: string | null,
): boolean {
  return (
    tabId !== null &&
    ownerUserId !== null &&
    ownTabAt(tabId, chat, ownerUserId) === null &&
    otherOwnersTabAt(tabId, chat, ownerUserId)
  );
}

/**
 * Puts `chat` where its published copy stands, in the tab `copyInstanceId`. The
 * copy stays while another owner's tab holds the chat's address: the canvas
 * would close it for that tab. The copy names the chat's owner, whom `chat`
 * itself may not name.
 */
export function putChatInItsCopysTab(input: {
  readonly tabId: string;
  readonly paneId: string;
  readonly copyInstanceId: string;
  readonly chat: EpicCanvasTileRef;
}): void {
  const { tabId, paneId, copyInstanceId, chat } = input;
  const store = useEpicCanvasStore.getState();
  const copy = store.canvasByTabId[tabId]?.tilesByInstanceId[copyInstanceId];
  if (copy === undefined || !isPublishedChatTileRef(copy)) return;
  if (chat.type === "chat" && otherOwnersTabAt(tabId, chat, copy.ownerUserId))
    return;
  store.replacePublishedChatTileInTab(
    tabId,
    paneId,
    issueCopyReplacement(copy, chat),
  );
}

/**
 * Whether the chat tab `instanceId` is known to be another owner's than the one
 * asked for: `ownerUserId`, or where that is `null` the one owner the task's
 * records name at the tab's address, as {@link chatTileToOpen} reads it.
 */
export function isAnotherOwnersTab(
  tabId: string,
  instanceId: string,
  ownerUserId: string | null,
): boolean {
  const { canvasByTabId, tabsById } = useEpicCanvasStore.getState();
  const tile = canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  const taskId = tabsById[tabId]?.epicId;
  if (tile?.type !== "chat" || taskId === undefined) return false;
  const asked = ownerUserId ?? listedChatOwner(taskId, tile);
  return (
    asked !== null &&
    tabsAt(tabId, tile, asked).some(
      (tab) => tab.tile.instanceId === instanceId && tab.standing === "other",
    )
  );
}

/** Whether a tab at the address is another owner's. */
export function otherOwnersTabAt(
  tabId: string,
  chat: ChatAddress,
  ownerUserId: string,
): boolean {
  return tabsAt(tabId, chat, ownerUserId).some(
    (tab) => tab.standing === "other",
  );
}

/**
 * The tab of `ownerUserId` at the address. Only one the canvas finds by its
 * own ref: an earlier tab at the address can match that ref too, and would
 * come to the front in its place.
 */
function ownTabAt(
  tabId: string,
  chat: ChatAddress,
  ownerUserId: string,
): EpicArtifactRef | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const own = tabsAt(tabId, chat, ownerUserId).find(
    ({ tile, standing }) =>
      standing === "own" &&
      findPaneTabForRef(canvas, tile)?.instanceId === tile.instanceId,
  );
  return own?.tile ?? null;
}

/** The chat tabs at an address, each with what it is to `ownerUserId`. */
function tabsAt(
  tabId: string,
  chat: ChatAddress,
  ownerUserId: string,
): ReadonlyArray<{
  readonly tile: EpicArtifactRef;
  readonly standing: ChatTabStanding;
}> {
  const epicId = useEpicCanvasStore.getState().tabsById[tabId]?.epicId;
  if (epicId === undefined) return [];
  return tilesOf(tabId).flatMap((tile) => {
    if (
      tile.type !== "chat" ||
      tile.id !== chat.id ||
      tile.hostId !== chat.hostId
    )
      return [];
    const tab = {
      epicId,
      chatId: tile.id,
      hostId: tile.hostId,
      instanceId: tile.instanceId,
      ownerUserId: tile.ownerUserId,
    };
    return [{ tile, standing: chatTabStanding(tab, ownerUserId) }];
  });
}

function tilesOf(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).filter(
    (tile) => tile !== undefined,
  );
}

/** Whether `tile` is the published copy of this owner's chat. */
export function isPublishedCopyOf(
  tile: EpicCanvasTileRef | undefined,
  chat: {
    readonly chatId: string;
    readonly hostId: string;
    readonly userId: string;
  },
): tile is PublishedChatTileRef {
  return (
    tile !== undefined &&
    isPublishedChatTileRef(tile) &&
    tile.chatId === chat.chatId &&
    tile.ownerHostId === chat.hostId &&
    tile.ownerUserId === chat.userId
  );
}
