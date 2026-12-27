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
import type { RequestedChatTile } from "@/lib/canvas/tile-open/intent";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";

export interface ChatOpenTileInput {
  readonly taskId: string;
  readonly chatId: string;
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
  /** `RequestedChatTile`'s: a copy opens under it. */
  readonly publishedChatId?: string;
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
 * Chooses a chat tile once, at open time, and gives it with the chat's owner,
 * whom the tile of a chat with no copy does not name.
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
): RequestedChatTile {
  const { ownerPoolState = "legacy", publishedChatId } = input;
  const chat = { chatOwnerUserId: input.ownerUserId, publishedChatId };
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
    const node = makePublishedChatTileRef({
      taskId: input.taskId,
      chatId: publishedChatId ?? input.chatId,
      ownerUserId: input.ownerUserId,
      ownerHostId: input.ownerHostId,
      name: input.name,
      hostId: input.sessionHostId,
    });
    return { ...chat, node };
  }

  return {
    ...chat,
    node: {
      id: input.chatId,
      instanceId: uuidv4(),
      type: "chat",
      name: input.name,
      hostId: input.ownerHostId ?? input.sessionHostId,
      ...(input.ownerHostId !== null &&
      input.ownerUserId !== null &&
      ownerPoolState !== "legacy"
        ? { ownerUserId: input.ownerUserId }
        : {}),
    },
  };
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
 * Traycer cloud or a build that does not read them there, with the row's owner:
 * another person's chat can be at the same address. A reachable owner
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
}): RequestedChatTile {
  const { chat, name } = input;
  const { ownerUserId: chatOwnerUserId } = chat.identity;
  if (input.opensLive || staysOnItsHost(chat.ownerHostId)) {
    return {
      node: {
        id: chat.identity.chatId,
        instanceId: uuidv4(),
        type: "chat",
        name,
        hostId: chat.ownerHostId,
      },
      chatOwnerUserId,
    };
  }
  return {
    node: makePublishedChatTileRef({
      taskId: chat.identity.taskId,
      chatId: chat.identity.chatId,
      ownerUserId: chatOwnerUserId,
      ownerHostId: chat.ownerHostId,
      name,
      hostId: input.sessionHostId,
    }),
    chatOwnerUserId,
  };
}
