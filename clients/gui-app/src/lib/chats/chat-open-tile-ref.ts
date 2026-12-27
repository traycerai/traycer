import { v4 as uuidv4 } from "uuid";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import { sandboxTileOverlay } from "@/components/hosts/sandbox-card-model";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import {
  isStartedHostEntry,
  type ChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { readHeldEnvironmentArmChats } from "@/hooks/environment/use-environment-arms";
import {
  cloudChatViewerIdSnapshot,
  readCachedCloudChatPublicId,
  statedPublicIdFromList,
} from "@/lib/chats/cloud-chat-list-cache";
import { queryClient } from "@/lib/query-client";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TileIdentity } from "@/stores/epics/canvas/actions";
import {
  type CanvasTiles,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  hasConflictingChatPublicIds,
  isChatTabTileRef,
  type EpicArtifactRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";

export function statedCloudChatPublicId(chat: CloudChatSummary): string | null {
  return "publicId" in chat && typeof chat.publicId === "string"
    ? chat.publicId
    : null;
}

export function cloudChatIdentity(chat: CloudChatSummary): {
  readonly chatId: string;
  readonly publicId: string | null;
} {
  return {
    chatId: chat.identity.chatId,
    publicId:
      statedCloudChatPublicId(chat) ??
      knownChatPublicId(
        {
          taskId: chat.identity.taskId,
          chatId: chat.identity.chatId,
          ownerHostId: chat.ownerHostId,
          ownerUserId: chat.identity.ownerUserId,
        },
        undefined,
      ),
  };
}

interface ChatTileRecordAddress {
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
  const chats = taskAsDrawn(handle.store.getState()).chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const row = chats[chatId];
  return (row.hostId ?? getEpicSessionHandleHostId(handle)) === hostId
    ? row.userId
    : null;
}

/** The identity already held for this exact address, without requesting a read. */
export function knownChatPublicId(
  address: ChatTileRecordAddress,
  canvas: CanvasTiles | undefined,
): string | null {
  const { taskId, chatId, ownerHostId, ownerUserId } = address;
  if (ownerHostId === null || ownerUserId === null) return null;
  const fromRecord = publicIdOfHeldChat(address, undefined);
  if (fromRecord !== null) return fromRecord;

  return (
    publicIdOfListedChat(taskId, ownerUserId, ownerHostId, chatId) ??
    publicIdOfOpenChat(
      { taskId, chatId, ownerHostId, ownerUserId },
      canvas ?? useEpicCanvasStore.getState(),
    )
  );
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

function publicIdOfOpenChat(
  address: ChatTileRecordAddress & {
    readonly ownerHostId: string;
    readonly ownerUserId: string;
  },
  state: CanvasTiles,
): string | null {
  const { taskId, chatId, ownerHostId, ownerUserId } = address;
  let found: string | null = null;
  for (const tabId of state.openTabOrder) {
    if (state.tabsById[tabId]?.epicId !== taskId) continue;
    const tiles = state.canvasByTabId[tabId]?.tilesByInstanceId;
    for (const tile of Object.values(tiles ?? {})) {
      if (
        tile === undefined ||
        !isChatTabTileRef(tile) ||
        typeof tile.publicId !== "string"
      )
        continue;
      const backing = chatTileBackingAddress(taskId, tile);
      if (
        backing === null ||
        backing.chatId !== chatId ||
        backing.ownerHostId !== ownerHostId ||
        (tile.ownerUserId ??
          projectedChatOwner(taskId, chatId, ownerHostId)) !== ownerUserId
      ) {
        continue;
      }
      if (hasConflictingChatPublicIds(found, tile.publicId)) return null;
      found = tile.publicId;
    }
  }
  return found;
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
  canvas: CanvasTiles | undefined,
): T {
  if (typeof node.publicId === "string") return node;
  const address = chatTileBackingAddress(taskId, node);
  if (address === null) return node;
  const ownerUserId =
    checkedOwner ??
    node.ownerUserId ??
    projectedChatOwner(taskId, address.chatId, address.ownerHostId);
  const publicId = knownChatPublicId({ ...address, ownerUserId }, canvas);
  return publicId === null ? node : { ...node, publicId };
}

/** A matching view of the saved refs, filled from the same addresses as an open request. */
export function canvasWithKnownChatIds(
  taskId: string,
  canvas: EpicCanvasState,
  state: CanvasTiles | undefined,
): EpicCanvasState {
  let tiles: Record<string, EpicCanvasTileRef | undefined> | undefined;
  for (const [instanceId, tile] of Object.entries(canvas.tilesByInstanceId)) {
    if (tile === undefined || !isChatTabTileRef(tile)) continue;
    const identified = withKnownChatTilePublicId(
      taskId,
      tile,
      undefined,
      state,
    );
    if (identified === tile) continue;
    tiles ??= { ...canvas.tilesByInstanceId };
    tiles[instanceId] = identified;
  }
  return tiles === undefined ? canvas : { ...canvas, tilesByInstanceId: tiles };
}

export function chatIdsForCanvasMatch<T extends ChatTileMatch>(input: {
  readonly taskId: string | undefined;
  readonly canvas: EpicCanvasState;
  readonly node: T;
  readonly checkedOwner?: string | undefined;
  readonly state: CanvasTiles;
}): { readonly canvas: EpicCanvasState; readonly node: T } {
  const { taskId, canvas, node, checkedOwner, state } = input;
  if (
    taskId === undefined ||
    (node.type !== "chat" && node.type !== "published-chat")
  ) {
    return { canvas, node };
  }
  return {
    canvas: canvasWithKnownChatIds(taskId, canvas, state),
    node: withKnownChatTilePublicId(taskId, node, checkedOwner, state),
  };
}

type BoundChatTileInput = ChatTileRecordAddress & {
  readonly name: string;
  readonly hostId: string;
  readonly publicId?: string | null | undefined;
};

type LiveChatTileInput = BoundChatTileInput & {
  readonly type: "chat";
  readonly ownerTag: string | undefined;
};

type CopyChatTileInput = BoundChatTileInput & {
  readonly type: "published-chat";
  readonly ownerHostId: string;
  readonly ownerUserId: string;
};

/** Builds a tab with the already chosen reader and the record's known identity. */
export function makeBoundChatTileRef(input: LiveChatTileInput): EpicArtifactRef;
export function makeBoundChatTileRef(
  input: CopyChatTileInput,
): PublishedChatTileRef;
export function makeBoundChatTileRef(
  input: LiveChatTileInput | CopyChatTileInput,
): EpicArtifactRef | PublishedChatTileRef {
  const publicId = input.publicId ?? knownChatPublicId(input, undefined);
  if (input.type === "published-chat") {
    return makePublishedChatTileRef({ ...input, publicId });
  }
  return {
    id: input.chatId,
    ...(typeof publicId === "string" ? { publicId } : {}),
    instanceId: uuidv4(),
    type: "chat",
    name: input.name,
    hostId: input.hostId,
    ...(input.ownerTag === undefined ? {} : { ownerUserId: input.ownerTag }),
  };
}

export interface ChatOpenTileInput {
  readonly taskId: string;
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
  readonly name: string;
  /** Persisted immutable owner. Null only for legacy / optimistic records. */
  readonly ownerHostId: string | null;
  readonly ownerUserId: string | null;
  readonly ownerIsUnreachable: boolean;
  /**
   * Whether the owner host, though reachable, has refused this chat's epic
   * store as written by a newer build (`HOST_OLDER_THAN_DATA`). Read from
   * `useHostRefusesEpicStore`, which a live tile's fatal close feeds and an
   * in-place host upgrade retires.
   */
  readonly ownerRefusesStore: boolean;
  /** Host serving the Epic projection and any published-copy cloud read. */
  readonly sessionHostId: string;
  /**
   * Present for a chat with a copy in Traycer cloud (`publishedChatOwner`).
   */
  readonly ownerPoolState?: ChatOwnerPoolState;
}

/**
 * Whether opening this chat must use its published read-only copy.
 *
 * Two owner states send a chat there, and they are the same state from the
 * reader's side - the live transcript cannot be had from that machine: the
 * owner is unreachable, or it is reachable but too old for the store a newer
 * host wrote into this epic. A live tile on the second one would dial into
 * the host's `HOST_OLDER_THAN_DATA` refusal, which no retry can clear.
 *
 * Neither is enough by itself: the published read is keyed by task + owner
 * user + chat, so a legacy row without either owner field must retain the
 * live fallback instead of constructing an unaddressable tile.
 */
export function chatOpensPublishedCopy(
  input: Pick<
    ChatOpenTileInput,
    "ownerHostId" | "ownerUserId" | "ownerIsUnreachable" | "ownerRefusesStore"
  > & { readonly isChat: boolean },
): boolean {
  return (
    input.isChat &&
    input.ownerHostId !== null &&
    input.ownerUserId !== null &&
    (input.ownerIsUnreachable || input.ownerRefusesStore)
  );
}

/**
 * Whether a chat's tile is bound to its host although the host can't be
 * reached: in a build with a pool the tile itself reads the chat's copy, and a
 * chat with none has nothing else to show.
 */
function staysOnItsHost(ownerHostId: string | null): boolean {
  return (
    readProcessHostRpcTierPlan().pool !== null && ownerHostId !== POOL_HOST_ID
  );
}

/**
 * Chooses a chat tile once, at open time.
 *
 * Live chat tiles bind to their persisted owner for the tile's lifetime. A
 * tile with a complete cloud identity can read the pool's windows while its
 * owner is away; a chat with no copy there stays on its owner. Store refusals
 * and offline reads in builds without a pool use the published copy through
 * the Epic session host. Legacy or optimistic rows without an owner keep the
 * session-host live fallback.
 */
export function makeChatOpenTileRef(
  input: ChatOpenTileInput,
): EpicArtifactRef | PublishedChatTileRef {
  const { ownerPoolState = "legacy" } = input;
  const opensInPool =
    ownerPoolState === "offline" || ownerPoolState === "connecting";
  if (
    !opensInPool &&
    chatOpensPublishedCopy({
      ...input,
      isChat: true,
      ownerIsUnreachable:
        input.ownerIsUnreachable && !staysOnItsHost(input.ownerHostId),
    }) &&
    input.ownerHostId !== null &&
    input.ownerUserId !== null
  ) {
    return makeBoundChatTileRef({
      type: "published-chat",
      taskId: input.taskId,
      chatId: input.chatId,
      publicId: input.publicId,
      ownerUserId: input.ownerUserId,
      ownerHostId: input.ownerHostId,
      name: input.name,
      hostId: input.sessionHostId,
    });
  }

  return makeBoundChatTileRef({
    ...input,
    type: "chat",
    hostId: input.ownerHostId ?? input.sessionHostId,
    ownerTag:
      input.ownerHostId !== null && ownerPoolState !== "legacy"
        ? (input.ownerUserId ?? undefined)
        : undefined,
  });
}

/**
 * Whether the person can act in a chat this device holds no record of once it
 * opens: its host can be reached, or sleeps and starts for its chat. A caller
 * that is not a mounted row reads the directory facts the sidebar's row reads
 * (`useHostReachability`) off the connection registry at the moment it opens:
 * a missing, not-dialable or still-booting host, and an empty directory,
 * answer `false`, which is what "host-starting" lands on in the row too.
 */
export function cloudChatOpensLive(entry: HostDirectoryEntry | null): boolean {
  if (entry === null || isLocalHostBootingEntry(entry)) return false;
  return hostStartsForItsChats(entry) || hostUnavailability(entry) === null;
}

/**
 * A host the server has stopped or is moving in or out of its sleep, where
 * Traycer cloud shows its chats meanwhile. One out of credits, failed, ending
 * or still being created is none.
 */
export function hostStartsForItsChats(entry: HostDirectoryEntry): boolean {
  if (readProcessHostRpcTierPlan().pool === null || !isStartedHostEntry(entry))
    return false;
  const overlay = sandboxTileOverlay(entry.sandbox.state, entry.sandbox.frozen);
  return overlay?.kind === "asleep" || overlay?.kind === "moving";
}

/**
 * The same two refs the sidebar's cloud row opens, for a chat with no copy in
 * Traycer cloud or a build that does not read them there. A reachable owner
 * gets the ordinary live chat ref bound to that host: the tile subscribes
 * against it directly and does not need the chat in this device's projection.
 * So does any owner in a build with a pool, where no copy could show instead.
 * Else an unreachable owner gets the published copy, read on the Epic's
 * serving host.
 * The live tile's own published-copy fallback cannot stand in for that
 * choice: it recovers the owner from a SAME-host projection row, and a
 * cloud-only chat has none, so a live ref for an unreachable owner would show
 * a dead tile with no transcript where the sidebar shows the copy.
 */
export function makeCloudChatOpenTileRef(input: {
  readonly chat: CloudChatSummary;
  readonly name: string;
  readonly opensLive: boolean;
  /** Host serving the Epic projection and the published-copy cloud read. */
  readonly sessionHostId: string;
}): EpicArtifactRef | PublishedChatTileRef {
  const { chat, name } = input;
  const address = {
    taskId: chat.identity.taskId,
    chatId: chat.identity.chatId,
    publicId: cloudChatIdentity(chat).publicId,
    ownerUserId: chat.identity.ownerUserId,
    ownerHostId: chat.ownerHostId,
    name,
  };
  if (input.opensLive || staysOnItsHost(chat.ownerHostId)) {
    return makeBoundChatTileRef({
      ...address,
      type: "chat",
      hostId: chat.ownerHostId,
      ownerTag: undefined,
    });
  }
  return makeBoundChatTileRef({
    ...address,
    type: "published-chat",
    hostId: input.sessionHostId,
  });
}
