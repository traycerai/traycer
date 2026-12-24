import {
  isPersonalSandboxOwner,
  isTeamSandboxOwner,
  teamSandboxOwnerIdentity,
} from "./team-sandbox-owner-identity";
import { v4 as uuidv4 } from "uuid";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import { ownerSandboxOpensLive } from "@/hooks/chats/use-owner-sandbox-opens-live";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import type { ChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type {
  EpicArtifactRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";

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
  /** Present when the row has a published head and can use the pool. */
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
 * Chooses a chat tile once, at open time.
 *
 * Live chat tiles bind to their persisted owner for the tile's lifetime. A
 * tile with a complete cloud identity can read the pool's windows while its
 * owner is away. Store refusals and offline reads in builds without a pool
 * use the published copy through the Epic session host. Legacy or optimistic
 * rows without an owner keep the session-host live fallback.
 */
export function makeChatOpenTileRef(
  input: ChatOpenTileInput,
): EpicArtifactRef | PublishedChatTileRef {
  const { ownerPoolState = "legacy" } = input;
  const opensInPool =
    ownerPoolState === "offline" || ownerPoolState === "connecting";
  // Just after a wake the host list can still call a sandbox unreachable.
  const stateDecides =
    ownerPoolState === "ready" ||
    (ownerPoolState === "holding" && isPersonalSandboxOwner(input.ownerHostId));
  if (
    !opensInPool &&
    chatOpensPublishedCopy({
      ...input,
      isChat: true,
      ownerIsUnreachable: !stateDecides && input.ownerIsUnreachable,
    }) &&
    input.ownerHostId !== null &&
    input.ownerUserId !== null
  ) {
    return makePublishedChatTileRef({
      taskId: input.taskId,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
      ownerHostId: input.ownerHostId,
      name: input.name,
      hostId: input.sessionHostId,
    });
  }

  return {
    id: input.chatId,
    instanceId: uuidv4(),
    type: "chat",
    name: input.name,
    hostId: input.ownerHostId ?? input.sessionHostId,
    ...(input.ownerHostId !== null &&
    input.ownerUserId !== null &&
    (ownerPoolState !== "legacy" ||
      (input.ownerUserId.startsWith("env_") &&
        isTeamSandboxOwner(input.ownerHostId)))
      ? { ownerUserId: input.ownerUserId }
      : {}),
  };
}

/**
 * Whether a chat this device holds no record of opens LIVE against its owner
 * host, or as the published copy the owner last uploaded. The sidebar's cloud
 * row answers this with `useHostReachability` plus `useOwnerSandboxOpensLive`;
 * a caller that is not a mounted row reads the same directory facts off the
 * connection registry at the moment it opens. The verdicts agree where
 * they can both be reached from here: a listed, dialable owner opens live; a
 * missing, not-dialable or still-booting one, and an empty directory, keep
 * the published copy, which is what "host-starting" lands on in the row too.
 * A sandbox owner at rest opens live where the pool serves it.
 */
export function cloudChatOpensLive(
  entry: HostDirectoryEntry | null,
  witnessPresent: boolean,
): boolean {
  if (ownerSandboxOpensLive(entry, witnessPresent)) return true;
  if (entry === null || isLocalHostBootingEntry(entry)) return false;
  return hostUnavailability(entry) === null;
}

/**
 * The same two refs the sidebar's cloud row opens. A reachable owner gets the
 * ordinary live chat ref bound to that host: the tile subscribes against it
 * directly and does not need the chat in this device's projection. An
 * unreachable owner gets the published copy, read on the Epic's serving host.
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
  if (input.opensLive) {
    return {
      id: chat.identity.chatId,
      instanceId: uuidv4(),
      type: "chat",
      name,
      hostId: chat.ownerHostId,
      ...(teamSandboxOwnerIdentity(
        chat.ownerHostId,
        chat.identity.ownerUserId,
      ) !== undefined
        ? { ownerUserId: chat.identity.ownerUserId }
        : {}),
    };
  }
  return makePublishedChatTileRef({
    taskId: chat.identity.taskId,
    chatId: chat.identity.chatId,
    ownerUserId: chat.identity.ownerUserId,
    ownerHostId: chat.ownerHostId,
    name,
    hostId: input.sessionHostId,
  });
}
