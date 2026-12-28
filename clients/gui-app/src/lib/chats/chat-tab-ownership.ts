import type { QueryClient } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type {
  CloudChatSummaryV16,
  ListCloudChatsResponseV16,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  acceptedChatMoves,
  clearChatLiveMove,
  clearMovedChatStreamFailures,
  getChatLiveMove,
  observeNumberedChatRecord,
  readNumberedChatMove,
  recordChatMovedOwner,
  type NumberedChatStay,
} from "@/lib/chats/chat-live-move-state";
import {
  cloudChatViewerIdSnapshot,
  matchesCloudChatTaskQueryKey,
  readCachedCloudChatsForTask,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  statedCloudChatPublicId,
  withKnownChatTilePublicId,
} from "@/lib/chats/held-chat-public-id";
import { cloudRowIsViewersOwn } from "@/lib/chats/unified-chat-list";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { evictLastLiveChat } from "@/stores/chats/last-live-chat";
import { dropKeptPicksOnOtherHosts } from "@/stores/composer/kept-picks-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  sameChat,
  hasConflictingChatPublicIds,
  type EpicArtifactRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type TileLayoutNode,
} from "@/stores/epics/canvas/types";
import {
  chatRecordKey,
  chatRecordWatermarkRank,
} from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * Session-registry hooks wired by `chat-session-registry.ts` at module load so
 * ownership resolution and tab relocation can inspect/evict stale
 * `CHAT_NOT_VISIBLE` sessions without introducing a module cycle into
 * `chat-session-store.ts`.
 */
export interface MovedChatSessionHooks {
  readonly evictStaleNotVisible: (
    epicId: string,
    chatId: string,
    hostId: string,
  ) => void;
  readonly hasNotVisibleSession: (
    epicId: string,
    chatId: string,
    hostId: string,
  ) => boolean;
}

let movedChatSessionHooks: MovedChatSessionHooks = {
  evictStaleNotVisible: () => undefined,
  hasNotVisibleSession: () => false,
};

export function setMovedChatSessionHooks(hooks: MovedChatSessionHooks): void {
  movedChatSessionHooks = hooks;
}

export function evictMovedChatNotVisibleSessions(
  epicId: string,
  chatId: string,
  hostId: string,
): void {
  if (!isConcreteChatHostId(hostId)) return;
  movedChatSessionHooks.evictStaleNotVisible(epicId, chatId, hostId);
}

/**
 * Whether `hostId` names a real owning computer or sandbox (never empty,
 * placeholder, or the pool).
 */
export function isConcreteChatHostId(
  hostId: string | null | undefined,
): hostId is string {
  return (
    typeof hostId === "string" &&
    hostId.length > 0 &&
    hostId !== UNKNOWN_HOST_PLACEHOLDER &&
    hostId !== POOL_HOST_ID
  );
}

function ownerMatchesCloudRow(
  row: CloudChatSummary,
  tileOwnerUserId: string | undefined,
  viewerUserId: string | null,
): boolean {
  if (tileOwnerUserId !== undefined) {
    return row.identity.ownerUserId === tileOwnerUserId;
  }
  if (viewerUserId !== null && viewerUserId.length > 0) {
    return (
      row.identity.ownerUserId === viewerUserId || cloudRowIsViewersOwn(row)
    );
  }
  return cloudRowIsViewersOwn(row);
}

function ownerMatchesProjection(
  chat: ChatProjection,
  tileOwnerUserId: string | undefined,
  viewerUserId: string | null,
): boolean {
  if (tileOwnerUserId !== undefined) {
    return chat.userId === tileOwnerUserId;
  }
  return (
    chat.ownedByViewer ||
    (viewerUserId !== null &&
      viewerUserId.length > 0 &&
      chat.userId === viewerUserId)
  );
}

function ownerMatchesRecordRef(
  ref: ChatRecordRef,
  tileOwnerUserId: string | undefined,
  viewerUserId: string | null,
): boolean {
  if (tileOwnerUserId !== undefined) {
    return ref.ownerUserId === tileOwnerUserId;
  }
  return (
    viewerUserId !== null &&
    viewerUserId.length > 0 &&
    ref.ownerUserId === viewerUserId
  );
}

function collectMatchingCloudRows(input: {
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
  readonly tileOwnerUserId: string | undefined;
  readonly viewerUserId: string | null;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly armChats: readonly CloudChatSummary[] | undefined;
}): readonly CloudChatSummary[] {
  const combined: CloudChatSummary[] = [];
  if (input.cloudChats !== undefined) {
    for (const row of input.cloudChats) {
      if (
        row.identity.chatId === input.chatId &&
        !hasConflictingChatPublicIds(
          input.publicId,
          statedCloudChatPublicId(row),
        )
      ) {
        combined.push(row);
      }
    }
  }
  if (input.armChats !== undefined) {
    for (const row of input.armChats) {
      if (
        row.identity.chatId === input.chatId &&
        !hasConflictingChatPublicIds(
          input.publicId,
          statedCloudChatPublicId(row),
        )
      ) {
        combined.push(row);
      }
    }
  }
  if (combined.length === 0) return combined;
  const direct = combined.filter((row) =>
    ownerMatchesCloudRow(row, input.tileOwnerUserId, input.viewerUserId),
  );
  if (direct.length > 0) return direct;
  // Untagged team-sandbox chat: environment-owned (`env_*`) rows belong to the
  // task's shared team environment rather than the personal viewer id.
  if (input.tileOwnerUserId === undefined) {
    const envRows = combined.filter((row) =>
      row.identity.ownerUserId.startsWith("env_"),
    );
    if (envRows.length > 0) return envRows;
  }
  return [];
}

function uniqueConcreteHostOf(
  rows: readonly CloudChatSummary[],
): string | null {
  let host: string | null = null;
  for (const row of rows) {
    if (!isConcreteChatHostId(row.ownerHostId)) continue;
    if (host === null) host = row.ownerHostId;
    else if (host !== row.ownerHostId) return null;
  }
  return host;
}

function highestWatermarkRefHost(
  refs: Readonly<Record<string, ChatRecordRef>> | undefined,
  input: {
    readonly chatId: string;
    readonly publicId?: string | null | undefined;
    readonly tileHostId: string;
    readonly tileOwnerUserId: string | undefined;
    readonly viewerUserId: string | null;
  },
): string | null {
  if (refs === undefined) return null;
  let bestHost: string | null = null;
  let bestRank = -1;
  let tileHostRank = -1;
  for (const ref of Object.values(refs)) {
    if (
      ref.chatId !== input.chatId ||
      hasConflictingChatPublicIds(input.publicId, ref.publicId) ||
      ref.pendingMove ||
      !isConcreteChatHostId(ref.hostId) ||
      !ownerMatchesRecordRef(ref, input.tileOwnerUserId, input.viewerUserId)
    ) {
      continue;
    }
    const rank = chatRecordWatermarkRank(ref.ownerEpoch);
    if (ref.hostId === input.tileHostId && rank > tileHostRank) {
      tileHostRank = rank;
    }
    if (rank > bestRank) {
      bestRank = rank;
      bestHost = ref.hostId;
    }
  }
  if (bestHost === null) return null;
  // Fork protection: if `tileHostId` still holds an active record at the same
  // or higher transfer watermark, never steal that tab.
  if (tileHostRank >= bestRank) return input.tileHostId;
  return bestHost;
}

export interface ResolveMovedChatOwnerInput {
  readonly epicId: string;
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
  readonly tileHostId: string;
  readonly tileOwnerUserId: string | undefined;
  readonly viewerUserId: string | null;
  readonly projectedChat: ChatProjection | null;
  readonly chatRecordRefs: Readonly<Record<string, ChatRecordRef>> | undefined;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly cloudChatsFetching: boolean;
  readonly armChats: readonly CloudChatSummary[] | undefined;
  readonly witnessOwnerHostId: string | null | undefined;
}

function projectedOwnerHostIdOf(
  input: ResolveMovedChatOwnerInput,
): string | null {
  const { projectedChat, tileOwnerUserId, viewerUserId } = input;
  if (projectedChat === null || projectedChat.pendingMove) return null;
  if (!ownerMatchesProjection(projectedChat, tileOwnerUserId, viewerUserId)) {
    return null;
  }
  if (!isConcreteChatHostId(projectedChat.hostId)) return null;
  const record =
    projectedChat.userId === null
      ? undefined
      : input.chatRecordRefs?.[
          chatRecordKey(
            projectedChat.userId,
            projectedChat.hostId,
            input.chatId,
          )
        ];
  return hasConflictingChatPublicIds(input.publicId, record?.publicId)
    ? null
    : projectedChat.hostId;
}

function resolveAuthoritativeOwnerHost(
  input: ResolveMovedChatOwnerInput,
  matchingCloudRows: readonly CloudChatSummary[],
): string | null {
  const { epicId, chatId, tileHostId, tileOwnerUserId, viewerUserId } = input;
  // When the cloud row exists, it is the single global authority on which host
  // currently owns `(taskId, ownerUserId, chatId)`. The old host's open epic
  // projection can keep a pre-move `chats.byId` / `chatRecordRefs` entry (even
  // with `deltaSeq !== null` and a prior `ownerEpoch`) after the chat moved
  // away, so a local projection must never override the cloud owner.
  if (matchingCloudRows.length > 0) {
    const cloudOwnerHostId = uniqueConcreteHostOf(matchingCloudRows);
    if (cloudOwnerHostId === null) return null;
    return cloudOwnerHostId;
  }
  const refHost = highestWatermarkRefHost(input.chatRecordRefs, {
    chatId,
    publicId: input.publicId,
    tileHostId,
    tileOwnerUserId,
    viewerUserId,
  });
  const candidate = refHost ?? projectedOwnerHostIdOf(input);
  if (candidate === null || candidate === tileHostId) return null;
  if (movedChatSessionHooks.hasNotVisibleSession(epicId, chatId, candidate)) {
    return null;
  }
  return candidate;
}

function tileOwnedByViewerForLiveMove(
  tileOwnerUserId: string | undefined,
  viewerUserId: string | null,
): boolean {
  if (tileOwnerUserId === undefined) return true;
  return (
    viewerUserId !== null &&
    viewerUserId.length > 0 &&
    tileOwnerUserId === viewerUserId
  );
}

type NumberedOwnerInput = Pick<
  ResolveMovedChatOwnerInput,
  | "epicId"
  | "tileHostId"
  | "chatRecordRefs"
  | "chatId"
  | "publicId"
  | "tileOwnerUserId"
  | "viewerUserId"
>;

function latestNumberedChatRecord(
  input: NumberedOwnerInput,
  ownerUserId: string | undefined,
  floor: number,
  preferredHostId: string,
): NumberedChatStay | null {
  let newest: NumberedChatStay | null = null;
  for (const ref of Object.values(input.chatRecordRefs ?? {})) {
    if (
      ref.chatId !== input.chatId ||
      hasConflictingChatPublicIds(input.publicId, ref.publicId) ||
      ref.pendingMove ||
      !isConcreteChatHostId(ref.hostId) ||
      ref.ownerEpoch === "unstated" ||
      ref.ownerEpoch <= floor
    ) {
      continue;
    }
    const matchesOwner =
      ownerUserId === undefined
        ? ownerMatchesRecordRef(ref, input.tileOwnerUserId, input.viewerUserId)
        : ref.ownerUserId === ownerUserId;
    if (!matchesOwner) continue;
    if (
      newest === null ||
      ref.ownerEpoch > newest.ownerEpoch ||
      (ref.ownerEpoch === newest.ownerEpoch && ref.hostId === preferredHostId)
    ) {
      newest = {
        ownerEpoch: ref.ownerEpoch,
        ownerHostId: ref.hostId,
        ownerUserId: ref.ownerUserId,
      };
    }
  }
  return newest;
}

// An open tile waits for the destination snapshot. After the last tab
// closes the owner's confirmed record is enough, even without a stream.
export function settleClosedChatMoves(
  epicId: string,
  chatRecordRefs: ResolveMovedChatOwnerInput["chatRecordRefs"],
  viewerUserId: string | null,
): void {
  for (const { chatId, operationId } of acceptedChatMoves(epicId)) {
    const move = readNumberedChatMove(epicId, chatId);
    if (!move?.answered || move.operationId !== operationId) continue;
    const stay = move.pending ?? move.confirmed;
    if (!stay) continue;
    const state = useEpicCanvasStore.getState();
    const open = Object.values(state.tabsById).some((tab) => {
      if (tab?.epicId !== epicId) return false;
      const canvas = state.canvasByTabId[tab.tabId];
      return (
        canvas &&
        collectPanes(canvas.root).some((pane) =>
          pane.tabInstanceIds.some((id) => {
            const tile = canvas.tilesByInstanceId[id];
            return (
              tile?.type === "chat" &&
              tile.id === chatId &&
              (tile.ownerUserId === undefined ||
                tile.ownerUserId === stay.ownerUserId)
            );
          }),
        )
      );
    });
    if (open) continue;
    if (move.pending) {
      numberedOwnerFromRecords({
        epicId,
        chatRecordRefs,
        chatId,
        tileHostId: stay.ownerHostId,
        tileOwnerUserId: stay.ownerUserId,
        viewerUserId,
      });
      if (readNumberedChatMove(epicId, chatId)?.pending) continue;
    }
    clearChatLiveMove(epicId, chatId);
  }
}

function numberedOwnerFromRecords(
  input: NumberedOwnerInput,
): string | undefined {
  const { epicId, chatId, tileOwnerUserId, tileHostId } = input;
  const move = readNumberedChatMove(epicId, chatId);
  if (move === undefined) return undefined;
  const owner =
    (move.pending ?? move.confirmed)?.ownerUserId ?? tileOwnerUserId;
  if (tileOwnerUserId !== undefined && owner !== tileOwnerUserId)
    return undefined;
  const newest = latestNumberedChatRecord(
    input,
    owner,
    move.confirmed?.ownerEpoch ?? -1,
    move.pending?.ownerHostId ?? tileHostId,
  );
  if (newest !== null) observeNumberedChatRecord(epicId, chatId, newest);
  const current = readNumberedChatMove(epicId, chatId);
  return current?.answered === true
    ? (current.pending ?? current.confirmed)?.ownerHostId
    : undefined;
}

/**
 * Resolves the authoritative owning `hostId` for an open or restored `chat`
 * tile when the bot has moved to a different host; returns `null` when the
 * tile should stay on `tileHostId`.
 *
 * Computes one deterministic owner host from the task's authoritative sources
 * (active live move, serving witness, cloud/arm rows, and projected chat
 * records) so swapping a tab to the returned host converges in one step with
 * no ping-pong. Fork/collaborator tabs whose own host still holds a matching
 * active record are never stolen.
 */
export function resolveMovedChatOwnerHostId(
  input: ResolveMovedChatOwnerInput,
): string | null {
  const { epicId, chatId, tileHostId, tileOwnerUserId, viewerUserId } = input;
  if (!isConcreteChatHostId(tileHostId)) return null;

  const numberedHostId = numberedOwnerFromRecords(input);
  if (numberedHostId !== undefined) {
    return numberedHostId === tileHostId ? null : numberedHostId;
  }
  if (tileOwnedByViewerForLiveMove(tileOwnerUserId, viewerUserId)) {
    const liveMove = getChatLiveMove(epicId, chatId);
    if (
      liveMove?.phase === "moving" &&
      isConcreteChatHostId(liveMove.targetHostId)
    ) {
      return liveMove.targetHostId === tileHostId
        ? null
        : liveMove.targetHostId;
    }
  }
  if (isConcreteChatHostId(input.witnessOwnerHostId)) {
    return input.witnessOwnerHostId === tileHostId
      ? null
      : input.witnessOwnerHostId;
  }
  // Never yank a tab based on a stale local projection or pre-refetch cloud
  // list while `epic.listCloudChats` is mid-flight.
  if (input.cloudChatsFetching) return null;

  const matchingCloudRows = collectMatchingCloudRows({
    chatId,
    publicId: input.publicId,
    tileOwnerUserId,
    viewerUserId,
    cloudChats: input.cloudChats,
    armChats: input.armChats,
  });
  const authoritativeHostId = resolveAuthoritativeOwnerHost(
    input,
    matchingCloudRows,
  );
  if (authoritativeHostId === null || authoritativeHostId === tileHostId) {
    return null;
  }
  return authoritativeHostId;
}

/**
 * Detects a live transfer delta (`ownerEpoch > 0`, `deltaSeq !== null`) in
 * `chatRecordRefs` whose host disagrees with the cached cloud list, returning
 * a dedupe key for a one-shot `epic.listCloudChats` refresh so another window
 * observing a transfer catches up from the cloud authority.
 */
export function unseenTransferDeltaRefetchKey(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
  readonly tileOwnerUserId: string | undefined;
  readonly viewerUserId: string | null;
  readonly chatRecordRefs: Readonly<Record<string, ChatRecordRef>> | undefined;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
}): string | null {
  const {
    epicId,
    chatId,
    tileOwnerUserId,
    viewerUserId,
    chatRecordRefs,
    cloudChats,
  } = input;
  if (chatRecordRefs === undefined || cloudChats === undefined) return null;
  const matchingCloudRows = collectMatchingCloudRows({
    chatId,
    publicId: input.publicId,
    tileOwnerUserId,
    viewerUserId,
    cloudChats,
    armChats: undefined,
  });
  const cloudOwnerHostId = uniqueConcreteHostOf(matchingCloudRows);
  if (cloudOwnerHostId === null) return null;

  let bestRef: ChatRecordRef | null = null;
  let bestRank = 0;
  for (const ref of Object.values(chatRecordRefs)) {
    if (
      ref.chatId !== chatId ||
      hasConflictingChatPublicIds(input.publicId, ref.publicId) ||
      ref.pendingMove ||
      ref.deltaSeq === null ||
      !isConcreteChatHostId(ref.hostId) ||
      ref.hostId === cloudOwnerHostId ||
      !ownerMatchesRecordRef(ref, tileOwnerUserId, viewerUserId)
    ) {
      continue;
    }
    const rank = chatRecordWatermarkRank(ref.ownerEpoch);
    if (rank <= bestRank) continue;
    if (
      movedChatSessionHooks.hasNotVisibleSession(epicId, chatId, ref.hostId)
    ) {
      continue;
    }
    bestRank = rank;
    bestRef = ref;
  }
  if (bestRef === null) return null;
  return `${epicId}:${chatId}:${bestRef.hostId}:${String(bestRef.deltaSeq)}`;
}

/**
 * Finds the cached `epic.listCloudChats` row confirming that `hostId` owns
 * `(epicId, chatId)` for the given owner/viewer, or `null` when none confirms
 * it. Used by moved-tab marks and stale-session eviction.
 */
export function findCachedCloudChatRowForHost(input: {
  readonly queryClient: QueryClient;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | null;
  readonly viewerUserId: string | null;
}): CloudChatSummaryV16 | null {
  const { queryClient, epicId, chatId, hostId, ownerUserId, viewerUserId } =
    input;
  if (!isConcreteChatHostId(hostId)) return null;
  const epicHandle = getOpenEpicRegistry().peek(epicId);
  const preferredHostId =
    epicHandle === null ? null : getEpicSessionHandleHostId(epicHandle);
  const cached = readCachedCloudChatsForTask(
    queryClient,
    epicId,
    preferredHostId,
  );
  if (cached === undefined) return null;
  const onHost = cached.filter(
    (row) => row.identity.chatId === chatId && row.ownerHostId === hostId,
  );
  if (onHost.length === 0) return null;
  const tileOwnerUserId = ownerUserId ?? undefined;
  const direct = onHost.filter((row) =>
    ownerMatchesCloudRow(row, tileOwnerUserId, viewerUserId),
  );
  if (direct.length > 0) return direct[0];
  if (ownerUserId === null) {
    const envRow = onHost.find((row) =>
      row.identity.ownerUserId.startsWith("env_"),
    );
    if (envRow !== undefined) return envRow;
    if (onHost.length === 1) return onHost[0];
  }
  return null;
}

/**
 * Imperative current-owner lookup for Back/Forward and Reopen Closed Tab:
 * peeks the open epic store (without bumping MRU recency) and the cached
 * `epic.listCloudChats` query to resolve whether `chatId` moved away from
 * `staleHostId`.
 */
export function resolveCurrentChatOwnerHostId(input: {
  readonly queryClient: QueryClient;
  readonly epicId: string;
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
  readonly staleHostId: string;
  readonly ownerUserId: string | undefined;
}): string | null {
  const { queryClient, epicId, chatId, staleHostId, ownerUserId } = input;
  if (!isConcreteChatHostId(staleHostId)) return null;
  const epicHandle = getOpenEpicRegistry().peek(epicId);
  const epicState = epicHandle?.store.getState() ?? null;
  const preferredHostId =
    epicHandle === null ? null : getEpicSessionHandleHostId(epicHandle);
  const viewer = cloudChatViewerIdSnapshot();
  const projectedChat =
    epicState !== null && Object.hasOwn(epicState.chats.byId, chatId)
      ? epicState.chats.byId[chatId]
      : null;
  const cloudChats = readCachedCloudChatsForTask(
    queryClient,
    epicId,
    preferredHostId,
  );
  return resolveMovedChatOwnerHostId({
    epicId,
    chatId,
    publicId: input.publicId,
    tileHostId: staleHostId,
    tileOwnerUserId: ownerUserId,
    viewerUserId: viewer.length > 0 ? viewer : null,
    projectedChat,
    chatRecordRefs: epicState?.chatRecordRefs.byKey,
    cloudChats,
    cloudChatsFetching: false,
    armChats: undefined,
    witnessOwnerHostId: undefined,
  });
}

/**
 * A fresh instance of `tile` bound to `ownerHostId`. Everything that says whose
 * chat it is (`ownerUserId`, the draft's owner) carries over.
 */
export function buildRelocatedChatNode(input: {
  readonly epicId: string;
  readonly tile: EpicArtifactRef;
  readonly ownerHostId: string;
  readonly ownerUserId?: string | undefined;
  readonly destinationPublicId?: string | null | undefined;
  readonly preferredName?: string | undefined;
}): EpicArtifactRef {
  const {
    epicId,
    tile,
    ownerHostId,
    ownerUserId,
    destinationPublicId,
    preferredName,
  } = input;
  const publicId = tile.publicId ?? destinationPublicId;
  return withKnownChatTilePublicId(
    epicId,
    {
      ...tile,
      instanceId: uuidv4(),
      hostId: ownerHostId,
      ...(typeof publicId === "string" ? { publicId } : {}),
      name:
        preferredName !== undefined && preferredName.length > 0
          ? preferredName
          : tile.name,
    },
    ownerUserId,
  );
}

function matchesStaleMovedChatTile(
  tile: EpicCanvasTileRef | undefined,
  args: {
    readonly chatId: string;
    readonly publicId?: string | null | undefined;
    readonly ownerHostId: string;
    readonly sourceHostId: string | null;
    readonly ownerUserId: string | undefined;
  },
): tile is EpicArtifactRef {
  if (
    tile?.type !== "chat" ||
    tile.id !== args.chatId ||
    hasConflictingChatPublicIds(tile.publicId, args.publicId) ||
    tile.hostId === args.ownerHostId
  ) {
    return false;
  }
  if (args.sourceHostId !== null && tile.hostId !== args.sourceHostId) {
    return false;
  }
  return (
    args.ownerUserId === undefined ||
    tile.ownerUserId === undefined ||
    tile.ownerUserId === args.ownerUserId
  );
}

/**
 * Replaces every stale `chat` tile for `chatId` in `epicId`'s open task tabs
 * whose bound host differs from `ownerHostId` (or matches `sourceHostId` when
 * given) with a fresh instance bound to `ownerHostId`.
 *
 * Preserves pane, tab slot index, active selection, bot mascot, and
 * `ownerUserId` without ever mutating `hostId` on an existing `instanceId`
 * (`tile-identity-invariant.ts`). If a tab for `(chatId, ownerHostId)` is
 * already open, closes the stale duplicate and focuses the live tab only when
 * the stale tab was active.
 */
export function replaceMovedChatTabsInEpic(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
  readonly ownerHostId: string;
  readonly sourceHostId: string | null;
  readonly ownerUserId: string | undefined;
  readonly name: string | undefined;
}): boolean {
  const { epicId, chatId, ownerHostId, sourceHostId, name } = args;
  if (!isConcreteChatHostId(ownerHostId)) return false;
  if (sourceHostId !== null && sourceHostId === ownerHostId) return false;
  // A move back would find the row and the picks from before this one.
  evictLastLiveChat({ epicId, chatId });
  dropKeptPicksOnOtherHosts({ epicId, chatId, hostId: ownerHostId });
  recordChatMovedOwner(epicId, chatId, ownerHostId);
  movedChatSessionHooks.evictStaleNotVisible(epicId, chatId, ownerHostId);
  clearMovedChatStreamFailures({
    epicId,
    chatId,
    originHostId: sourceHostId,
    excludeHostId: ownerHostId,
  });
  const state = useEpicCanvasStore.getState();
  let replaced = false;
  for (const tab of Object.values(state.tabsById)) {
    if (tab === undefined || tab.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (tile?.type !== "chat") continue;
        if (!matchesStaleMovedChatTile(tile, args)) continue;
        state.replacePublishedChatTileInTab(
          tab.tabId,
          pane.id,
          instanceId,
          buildRelocatedChatNode({
            epicId,
            tile,
            ownerHostId,
            ownerUserId: args.ownerUserId,
            destinationPublicId: args.publicId,
            preferredName: name,
          }),
        );
        replaced = true;
      }
    }
  }
  return replaced;
}

/**
 * Replaces any stale open `chat` tile for `(chatId, otherHostId)` inside one
 * task tab right before opening `(chatId, newHostId)` so opening a moved bot
 * never leaves a duplicate stale tab beside it.
 *
 * A tile is stale only when the same ownership sources the reconcile pass
 * reads name `newHostId` as the bot's owner. A shared chat id alone proves
 * nothing (a fork or collaborator chat keeps its own tab).
 */
export function dedupeStaleMovedChatBeforeOpen(input: {
  readonly queryClient: QueryClient;
  readonly epicId: string;
  readonly tabId: string;
  readonly node: EpicCanvasTileRef;
}): boolean {
  const { queryClient, epicId, tabId, node } = input;
  if (node.type !== "chat" || !isConcreteChatHostId(node.hostId)) return false;
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  const viewer = cloudChatViewerIdSnapshot();
  const cloudConfirmsDestination =
    findCachedCloudChatRowForHost({
      queryClient,
      epicId,
      chatId: node.id,
      hostId: node.hostId,
      ownerUserId: node.ownerUserId ?? null,
      viewerUserId: viewer.length > 0 ? viewer : null,
    }) !== null;
  if (cloudConfirmsDestination) {
    movedChatSessionHooks.evictStaleNotVisible(epicId, node.id, node.hostId);
    clearMovedChatStreamFailures({
      epicId,
      chatId: node.id,
      originHostId: null,
      excludeHostId: node.hostId,
    });
  }
  if (canvas === undefined) return false;

  let replaced = false;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (tile?.type !== "chat") continue;
      if (
        !matchesStaleMovedChatTile(tile, {
          chatId: node.id,
          publicId: node.publicId,
          ownerHostId: node.hostId,
          sourceHostId: null,
          ownerUserId: node.ownerUserId,
        }) ||
        resolveCurrentChatOwnerHostId({
          queryClient,
          epicId,
          chatId: tile.id,
          publicId: tile.publicId,
          staleHostId: tile.hostId,
          ownerUserId: tile.ownerUserId ?? node.ownerUserId,
        }) !== node.hostId
      ) {
        continue;
      }
      recordChatMovedOwner(epicId, tile.id, node.hostId);
      movedChatSessionHooks.evictStaleNotVisible(epicId, tile.id, node.hostId);
      clearMovedChatStreamFailures({
        epicId,
        chatId: tile.id,
        originHostId: tile.hostId,
        excludeHostId: node.hostId,
      });
      store.replacePublishedChatTileInTab(
        tabId,
        pane.id,
        instanceId,
        buildRelocatedChatNode({
          epicId,
          tile,
          ownerHostId: node.hostId,
          ownerUserId: node.ownerUserId,
          destinationPublicId: node.publicId,
          preferredName: node.name,
        }),
      );
      replaced = true;
    }
  }
  return replaced;
}

function patchCloudChatListOwnerHost(
  current: ListCloudChatsResponseV16 | undefined,
  chatId: string,
  sourceHostId: string,
  ownerHostId: string,
): ListCloudChatsResponseV16 | undefined {
  if (current === undefined) return current;
  let changed = false;
  const chats: ListCloudChatsResponseV16["chats"][number][] = [];
  for (const row of current.chats) {
    if (row.identity.chatId === chatId && row.ownerHostId === sourceHostId) {
      changed = true;
      chats.push({ ...row, ownerHostId });
    } else {
      chats.push(row);
    }
  }
  return changed ? { ...current, chats } : current;
}

/**
 * Optimistically patches cached `epic.listCloudChats` entries for `epicId`
 * after a confirmed move so automatic tab-ownership reconciliation never sees
 * a stale pre-move `ownerHostId` while invalidation refetches.
 */
export function patchCachedCloudChatOwnerHost(input: {
  readonly queryClient: QueryClient;
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly ownerHostId: string;
}): void {
  const { queryClient, epicId, chatId, sourceHostId, ownerHostId } = input;
  if (!isConcreteChatHostId(ownerHostId) || ownerHostId === sourceHostId) {
    return;
  }
  queryClient.setQueriesData<ListCloudChatsResponseV16>(
    {
      predicate: (query) =>
        matchesCloudChatTaskQueryKey(query.queryKey, epicId, ""),
    },
    (current) =>
      patchCloudChatListOwnerHost(current, chatId, sourceHostId, ownerHostId),
  );
}

interface RelocatedCanvasPlan {
  readonly tilesByInstanceId: Record<string, EpicCanvasTileRef>;
  readonly oldToNewId: ReadonlyMap<string, string>;
  readonly droppedDuplicateIds: ReadonlySet<string>;
  readonly duplicateSurvivorByDroppedId: ReadonlyMap<string, string>;
}

function buildRelocatedCanvasPlan(
  canvas: EpicCanvasState,
  replacements: ReadonlyMap<string, EpicCanvasTileRef>,
): RelocatedCanvasPlan {
  const tilesByInstanceId: Record<string, EpicCanvasTileRef> = {};
  const keptByHost = new Map<string, string[]>();
  const oldToNewId = new Map<string, string>();
  const droppedDuplicateIds = new Set<string>();
  const duplicateSurvivorByDroppedId = new Map<string, string>();

  // First keep tiles that did not move so a relocated stale duplicate yields
  // to an already-current tab in the same closed canvas.
  for (const [instanceId, tile] of Object.entries(canvas.tilesByInstanceId)) {
    if (tile === undefined || replacements.has(instanceId)) continue;
    tilesByInstanceId[instanceId] = tile;
    if (tile.type === "chat") {
      let kept = keptByHost.get(tile.hostId);
      if (kept === undefined) {
        kept = [];
        keptByHost.set(tile.hostId, kept);
      }
      kept.push(instanceId);
    }
  }

  for (const [oldInstanceId, replacement] of replacements) {
    if (replacement.type !== "chat") continue;
    let kept = keptByHost.get(replacement.hostId);
    if (kept === undefined) {
      kept = [];
      keptByHost.set(replacement.hostId, kept);
    }
    const survivorId = kept.find((id) => {
      const tile = tilesByInstanceId[id];
      return (
        tile.type === "chat" &&
        ((typeof tile.publicId === "string" &&
          typeof replacement.publicId === "string") ||
          tile.ownerUserId === replacement.ownerUserId) &&
        sameChat(tile, replacement)
      );
    });
    if (survivorId !== undefined) {
      // Another pane or slot already holds the live tab for this bot; drop the
      // stale duplicate so no instanceId ever appears in two panes.
      droppedDuplicateIds.add(oldInstanceId);
      duplicateSurvivorByDroppedId.set(oldInstanceId, survivorId);
      continue;
    }
    kept.push(replacement.instanceId);
    tilesByInstanceId[replacement.instanceId] = replacement;
    oldToNewId.set(oldInstanceId, replacement.instanceId);
  }

  return {
    tilesByInstanceId,
    oldToNewId,
    droppedDuplicateIds,
    duplicateSurvivorByDroppedId,
  };
}

function resolveCrossPaneActiveSurvivor(
  canvas: EpicCanvasState,
  plan: RelocatedCanvasPlan,
): {
  readonly nextActivePaneId: string | null;
  readonly forcedActiveTabByPaneId: ReadonlyMap<string, string>;
} {
  const forcedActiveTabByPaneId = new Map<string, string>();
  if (canvas.activePaneId === null) {
    return { nextActivePaneId: null, forcedActiveTabByPaneId };
  }
  const panes = collectPanes(canvas.root);
  const activePane = panes.find((pane) => pane.id === canvas.activePaneId);
  const activeTabId = activePane?.activeTabId ?? null;
  const survivorId =
    activeTabId === null
      ? undefined
      : plan.duplicateSurvivorByDroppedId.get(activeTabId);
  if (survivorId === undefined) {
    return { nextActivePaneId: canvas.activePaneId, forcedActiveTabByPaneId };
  }
  for (const pane of panes) {
    for (const id of pane.tabInstanceIds) {
      if (plan.droppedDuplicateIds.has(id)) continue;
      if ((plan.oldToNewId.get(id) ?? id) !== survivorId) continue;
      if (pane.id !== canvas.activePaneId) {
        forcedActiveTabByPaneId.set(pane.id, survivorId);
        return { nextActivePaneId: pane.id, forcedActiveTabByPaneId };
      }
      return { nextActivePaneId: canvas.activePaneId, forcedActiveTabByPaneId };
    }
  }
  return { nextActivePaneId: canvas.activePaneId, forcedActiveTabByPaneId };
}

function remapRelocatedIds(
  ids: readonly string[],
  plan: RelocatedCanvasPlan,
): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (plan.droppedDuplicateIds.has(id)) continue;
    const mapped = plan.oldToNewId.get(id) ?? id;
    if (seen.has(mapped)) continue;
    seen.add(mapped);
    next.push(mapped);
  }
  return next;
}

function resolvePaneActiveTab(input: {
  readonly paneId: string;
  readonly activeTabId: string | null;
  readonly nextTabs: readonly string[];
  readonly plan: RelocatedCanvasPlan;
  readonly forcedActiveTabByPaneId: ReadonlyMap<string, string>;
}): string | null {
  const { paneId, activeTabId, nextTabs, plan, forcedActiveTabByPaneId } =
    input;
  const nextTabSet = new Set(nextTabs);
  const forcedActive = forcedActiveTabByPaneId.get(paneId);
  if (forcedActive !== undefined && nextTabSet.has(forcedActive)) {
    return forcedActive;
  }
  if (activeTabId !== null) {
    const survivor = plan.duplicateSurvivorByDroppedId.get(activeTabId);
    if (survivor !== undefined && nextTabSet.has(survivor)) {
      return survivor;
    }
    if (!plan.droppedDuplicateIds.has(activeTabId)) {
      return plan.oldToNewId.get(activeTabId) ?? activeTabId;
    }
  }
  return nextTabs.length > 0 ? nextTabs[0] : null;
}

function remapRelocatedLayoutNode(
  node: TileLayoutNode,
  plan: RelocatedCanvasPlan,
  forcedActiveTabByPaneId: ReadonlyMap<string, string>,
): TileLayoutNode {
  if (node.kind === "group") {
    return {
      ...node,
      children: node.children.map((child) =>
        remapRelocatedLayoutNode(child, plan, forcedActiveTabByPaneId),
      ),
    };
  }
  const nextTabs = remapRelocatedIds(node.tabInstanceIds, plan);
  const previewTabId =
    node.previewTabId === null ||
    plan.droppedDuplicateIds.has(node.previewTabId)
      ? null
      : (plan.oldToNewId.get(node.previewTabId) ?? node.previewTabId);
  return {
    ...node,
    tabInstanceIds: nextTabs,
    activeTabId: resolvePaneActiveTab({
      paneId: node.id,
      activeTabId: node.activeTabId,
      nextTabs,
      plan,
      forcedActiveTabByPaneId,
    }),
    previewTabId,
    activationHistory: remapRelocatedIds(node.activationHistory, plan),
  };
}

/**
 * Rewrites moved `chat` tiles inside a recovered canvas snapshot (`reopen.ts`)
 * to fresh `instanceId`s bound to each bot's current owner host, preserving
 * pane structure, active/preview pointers, and deduplicating any duplicate
 * open tabs for the same bot.
 */
export function relocateMovedChatsInCanvas(
  canvas: EpicCanvasState,
  epicId: string,
  queryClient: QueryClient,
): EpicCanvasState {
  const replacements = new Map<string, EpicCanvasTileRef>();
  for (const [instanceId, tile] of Object.entries(canvas.tilesByInstanceId)) {
    if (tile?.type !== "chat") continue;
    const ownerHostId = resolveCurrentChatOwnerHostId({
      queryClient,
      epicId,
      chatId: tile.id,
      publicId: tile.publicId,
      staleHostId: tile.hostId,
      ownerUserId: tile.ownerUserId,
    });
    if (ownerHostId === null) continue;
    recordChatMovedOwner(epicId, tile.id, ownerHostId);
    movedChatSessionHooks.evictStaleNotVisible(epicId, tile.id, ownerHostId);
    clearMovedChatStreamFailures({
      epicId,
      chatId: tile.id,
      originHostId: tile.hostId,
      excludeHostId: ownerHostId,
    });
    replacements.set(
      instanceId,
      buildRelocatedChatNode({ epicId, tile, ownerHostId }),
    );
  }
  if (replacements.size === 0) return canvas;

  const plan = buildRelocatedCanvasPlan(canvas, replacements);
  const { nextActivePaneId, forcedActiveTabByPaneId } =
    resolveCrossPaneActiveSurvivor(canvas, plan);
  return {
    ...canvas,
    root:
      canvas.root === null
        ? null
        : remapRelocatedLayoutNode(canvas.root, plan, forcedActiveTabByPaneId),
    activePaneId: nextActivePaneId,
    tilesByInstanceId: plan.tilesByInstanceId,
  };
}
