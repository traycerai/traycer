import {
  chatTabStanding,
  type ChatTabStanding,
} from "@/lib/chats/known-chat-tile-owner";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { findPaneTabForRef } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  isPublishedChatTileRef,
  type EpicArtifactRef,
  type EpicCanvasTileRef,
  type PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const FROM_GATE: unique symbol = Symbol("from the chat open gate");

/**
 * The gate's leave to put `chat` in the tab of its owner's published copy. The
 * canvas store takes nothing else for that, and only this module can make one:
 * the mark is not exported.
 */
export interface CopyReplacement {
  readonly [FROM_GATE]: true;
  readonly copyInstanceId: string;
  readonly chat: EpicCanvasTileRef;
}

/** A chat's address: people's chats can share an id on one computer. */
interface ChatAddress {
  readonly id: string;
  readonly hostId: string;
}

interface ChatOpening {
  /** The header tab it opens in, or `null` for a task that has none. */
  readonly tabId: string | null;
  readonly node: EpicCanvasTileRef;
  /** The chat's owner where the opener knows it and `node` may not name it. */
  readonly ownerUserId: string | null;
  /** Asked as a second view of the chat (`dedupe` off, a middle-click). */
  readonly fresh: boolean;
}

/**
 * The tile to open for `node`. Every open of a chat asks it before the canvas
 * looks for a tab that is already open: a chat with nothing in Traycer cloud
 * names no owner, and the canvas matches it to any tab at its address,
 * whoever's that is.
 *
 * - The chat's owner's own tab is open: that tab.
 * - Else another owner's tab is: the chat's published copy. One owner's tab
 *   holds an address, and another owner's chat opens beside it read-only.
 * - Else `node` as it is, and also where the owner or the task's session is
 *   not known.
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
    opening.ownerUserId ??
    recordedOwner(session.store.getState(), node);
  if (ownerUserId === null) return node;
  const own = fresh ? null : ownTabAt(tabId, node, ownerUserId);
  if (own !== null) return own;
  if (!otherOwnersTabAt(tabId, node, ownerUserId)) return node;
  const chat = { chatId: node.id, hostId: node.hostId, userId: ownerUserId };
  const openCopy = fresh
    ? undefined
    : tilesOf(tabId).find((tile) => isPublishedCopyOf(tile, chat));
  if (openCopy !== undefined) return openCopy;
  return makePublishedChatTileRef({
    taskId,
    chatId: node.id,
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
 * Puts `chat` where its published copy `copy` stands. The copy stays while
 * another owner's tab holds the chat's address: the canvas would close it for
 * that tab. The copy names the chat's owner, whom `chat` itself may not name.
 */
export function putChatInItsCopysTab(input: {
  readonly tabId: string;
  readonly paneId: string;
  readonly copy: Pick<PublishedChatTileRef, "instanceId" | "ownerUserId">;
  readonly chat: EpicCanvasTileRef;
}): void {
  const { tabId, paneId, copy, chat } = input;
  if (chat.type === "chat" && otherOwnersTabAt(tabId, chat, copy.ownerUserId))
    return;
  useEpicCanvasStore.getState().replacePublishedChatTileInTab(tabId, paneId, {
    [FROM_GATE]: true,
    copyInstanceId: copy.instanceId,
    chat,
  });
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

/**
 * The owner the task's records name for the chat at an address. `null` when
 * they name none, or several: nothing then says whose chat is being opened.
 */
function recordedOwner(
  state: Pick<OpenEpicState, "chats" | "chatRecordRefs">,
  chat: ChatAddress,
): string | null {
  const owners = new Set<string>();
  if (Object.hasOwn(state.chats.byId, chat.id)) {
    const { hostId, userId } = state.chats.byId[chat.id];
    if (hostId === chat.hostId && userId !== null) owners.add(userId);
  }
  for (const ref of Object.values(state.chatRecordRefs.byKey)) {
    if (ref.chatId === chat.id && ref.hostId === chat.hostId)
      owners.add(ref.ownerUserId);
  }
  const [owner] = owners;
  return owners.size === 1 ? owner : null;
}
