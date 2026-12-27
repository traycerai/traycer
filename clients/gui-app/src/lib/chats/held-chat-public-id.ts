import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  cloudChatViewerIdSnapshot,
  readCachedCloudChatPublicId,
  statedPublicIdFromList,
} from "@/lib/chats/cloud-chat-list-cache";
import { readHeldEnvironmentArmChats } from "@/lib/environment-arm/held-environment-arm-chats";
import { queryClient } from "@/lib/query-client";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TileIdentity } from "@/stores/epics/canvas/actions";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";

export function statedCloudChatPublicId(chat: CloudChatSummary): string | null {
  return "publicId" in chat && typeof chat.publicId === "string"
    ? chat.publicId
    : null;
}

export interface ChatTileRecordAddress {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerHostId: string | null;
  readonly ownerUserId: string | null;
}

/** The ID stated by the held record at this exact address. */
export function publicIdOfHeldChat(
  address: ChatTileRecordAddress,
  refs: ChatRecordRefs | undefined,
): string | null {
  const { taskId, chatId, ownerHostId, ownerUserId } = address;
  if (ownerHostId === null || ownerUserId === null) return null;
  const records =
    refs ?? getOpenEpicRegistry().peek(taskId)?.store.getState().chatRecordRefs;
  return (
    records?.byKey[chatRecordKey(ownerUserId, ownerHostId, chatId)]?.publicId ??
    null
  );
}

/** Resolves an address for the ID lookup without qualifying the tile for access. */
function projectedChatOwner(
  taskId: string,
  chatId: string,
  hostId: string,
): string | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const row = chats[chatId];
  return (row.hostId ?? getEpicSessionHandleHostId(handle)) === hostId
    ? row.userId
    : null;
}

/** The identity already held for this exact address, without requesting a read. */
export function knownChatPublicId(
  address: ChatTileRecordAddress,
): string | null {
  const { taskId, chatId, ownerHostId, ownerUserId } = address;
  if (ownerHostId === null || ownerUserId === null) return null;
  const fromRecord = publicIdOfHeldChat(address, undefined);
  if (fromRecord !== null) return fromRecord;

  return publicIdOfListedChat(taskId, ownerUserId, ownerHostId, chatId);
}

function publicIdOfListedChat(
  taskId: string,
  ownerUserId: string,
  ownerHostId: string,
  chatId: string,
): string | null {
  const viewerId = cloudChatViewerIdSnapshot();
  if (
    viewerId.length === 0 ||
    !authorizesCloudCapability(useAuthStore.getState().status)
  ) {
    return null;
  }
  const address = { taskId, ownerUserId, ownerHostId, chatId };
  return (
    readCachedCloudChatPublicId(queryClient, address) ??
    statedPublicIdFromList(
      readHeldEnvironmentArmChats(taskId, viewerId, ownerUserId),
      address,
    )
  );
}

type ChatTileMatch = TileIdentity & {
  readonly chatId?: string;
  readonly ownerHostId?: string;
};

function chatTileBackingAddress(
  taskId: string,
  node: ChatTileMatch,
):
  | (Omit<ChatTileRecordAddress, "ownerUserId"> & {
      readonly ownerHostId: string;
    })
  | null {
  if (
    node.type === "published-chat" &&
    node.chatId !== undefined &&
    node.ownerHostId !== undefined
  ) {
    return { taskId, chatId: node.chatId, ownerHostId: node.ownerHostId };
  }
  return node.type === "chat" && typeof node.hostId === "string"
    ? { taskId, chatId: node.id, ownerHostId: node.hostId }
    : null;
}

/** Applies the known ID to a match without adding or changing owner evidence. */
export function withKnownChatTilePublicId<T extends ChatTileMatch>(
  taskId: string,
  node: T,
  checkedOwner: string | undefined,
): T {
  if (typeof node.publicId === "string") return node;
  const address = chatTileBackingAddress(taskId, node);
  if (address === null) return node;
  const ownerUserId =
    checkedOwner ??
    node.ownerUserId ??
    projectedChatOwner(taskId, address.chatId, address.ownerHostId);
  const publicId = knownChatPublicId({ ...address, ownerUserId });
  return publicId === null ? node : { ...node, publicId };
}
