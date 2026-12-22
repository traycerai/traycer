import type { QueryClient } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ListCloudChatsResponseV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { getChatLiveMove } from "@/lib/chats/chat-live-move-state";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { cloudRowIsViewersOwn } from "@/lib/chats/unified-chat-list";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { getAppHostClientSnapshot } from "@/lib/host/runtime";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  type EpicArtifactRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type TileLayoutNode,
} from "@/stores/epics/canvas/types";
import { chatRecordWatermarkRank } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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
  readonly tileOwnerUserId: string | undefined;
  readonly viewerUserId: string | null;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly armChats: readonly CloudChatSummary[] | undefined;
}): readonly CloudChatSummary[] {
  const combined: CloudChatSummary[] = [];
  if (input.cloudChats !== undefined) {
    for (const row of input.cloudChats) {
      if (row.identity.chatId === input.chatId) combined.push(row);
    }
  }
  if (input.armChats !== undefined) {
    for (const row of input.armChats) {
      if (row.identity.chatId === input.chatId) combined.push(row);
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

function hasLiveDeltaForHost(
  refs: Readonly<Record<string, ChatRecordRef>> | undefined,
  input: {
    readonly chatId: string;
    readonly hostId: string;
    readonly tileOwnerUserId: string | undefined;
    readonly viewerUserId: string | null;
  },
): boolean {
  if (refs === undefined) return false;
  for (const ref of Object.values(refs)) {
    if (
      ref.chatId === input.chatId &&
      ref.hostId === input.hostId &&
      !ref.pendingMove &&
      ref.deltaSeq !== null &&
      ownerMatchesRecordRef(ref, input.tileOwnerUserId, input.viewerUserId)
    ) {
      return true;
    }
  }
  return false;
}

function highestWatermarkRefHost(
  refs: Readonly<Record<string, ChatRecordRef>> | undefined,
  input: {
    readonly chatId: string;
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
  return isConcreteChatHostId(projectedChat.hostId)
    ? projectedChat.hostId
    : null;
}

function resolveAuthoritativeOwnerHost(
  input: ResolveMovedChatOwnerInput,
  matchingCloudRows: readonly CloudChatSummary[],
): string | null {
  const { chatId, tileHostId, tileOwnerUserId, viewerUserId } = input;
  const cloudOwnerHostId = uniqueConcreteHostOf(matchingCloudRows);
  const projectedHostId = projectedOwnerHostIdOf(input);

  if (cloudOwnerHostId !== null && projectedHostId !== null) {
    if (cloudOwnerHostId === projectedHostId) return cloudOwnerHostId;
    const liveDelta = hasLiveDeltaForHost(input.chatRecordRefs, {
      chatId,
      hostId: projectedHostId,
      tileOwnerUserId,
      viewerUserId,
    });
    return liveDelta ? projectedHostId : cloudOwnerHostId;
  }
  if (cloudOwnerHostId !== null) {
    const staysOnTileHost = matchingCloudRows.some(
      (row) => row.ownerHostId === tileHostId,
    );
    return staysOnTileHost ? null : cloudOwnerHostId;
  }
  const refHost = highestWatermarkRefHost(input.chatRecordRefs, {
    chatId,
    tileHostId,
    tileOwnerUserId,
    viewerUserId,
  });
  return refHost ?? projectedHostId;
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

  const liveMove = getChatLiveMove(epicId, chatId);
  if (
    liveMove?.phase === "moving" &&
    isConcreteChatHostId(liveMove.targetHostId)
  ) {
    return liveMove.targetHostId === tileHostId ? null : liveMove.targetHostId;
  }
  if (isConcreteChatHostId(input.witnessOwnerHostId)) {
    return input.witnessOwnerHostId === tileHostId
      ? null
      : input.witnessOwnerHostId;
  }

  const matchingCloudRows = collectMatchingCloudRows({
    chatId,
    tileOwnerUserId,
    viewerUserId,
    cloudChats: input.cloudChatsFetching ? undefined : input.cloudChats,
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

function isCloudChatListData(
  value: unknown,
): value is ListCloudChatsResponseV16 {
  return (
    typeof value === "object" &&
    value !== null &&
    "chats" in value &&
    Array.isArray(value.chats)
  );
}

function matchesCloudChatTaskQueryKey(
  key: readonly unknown[],
  epicId: string,
  viewerUserId: string,
): boolean {
  if (!hostQueryKeys.matchesMethodOnAnyHost(key, "epic.listCloudChats")) {
    return false;
  }
  const params = key[key[1] === "epic.listCloudChats" ? 2 : 3];
  if (
    typeof params !== "object" ||
    params === null ||
    !("taskId" in params) ||
    params.taskId !== epicId
  ) {
    return false;
  }
  return viewerUserId.length === 0 || key[key.length - 1] === viewerUserId;
}

function hasQueryClientCache(
  client: unknown,
): client is Pick<QueryClient, "getQueryData" | "getQueryCache"> {
  return (
    typeof client === "object" &&
    client !== null &&
    "getQueryData" in client &&
    typeof client.getQueryData === "function" &&
    "getQueryCache" in client &&
    typeof client.getQueryCache === "function"
  );
}

function readCachedCloudChatsForTask(
  queryClient: QueryClient,
  epicId: string,
  preferredHostId: string | null,
): readonly CloudChatSummary[] | undefined {
  if (!hasQueryClientCache(queryClient)) return undefined;
  const viewerUserId = cloudChatViewerIdSnapshot();
  const deletions = useCloudChatDeletions.getState();
  const tryHost = (
    hostId: string | null,
  ): readonly CloudChatSummary[] | undefined => {
    if (hostId === null || viewerUserId.length === 0) return undefined;
    const data = queryClient.getQueryData<ListCloudChatsResponseV16>(
      cloudChatListQueryKey({ hostId, viewerUserId, taskId: epicId }),
    );
    return data === undefined
      ? undefined
      : filterDeletedCloudChats(data.chats, deletions);
  };

  const preferred = tryHost(preferredHostId);
  if (preferred !== undefined) return preferred;

  const appHostId = getAppHostClientSnapshot()?.getActiveHostId() ?? null;
  const fromAppHost =
    appHostId === preferredHostId ? undefined : tryHost(appHostId);
  if (fromAppHost !== undefined) return fromAppHost;

  let newestChats: readonly CloudChatSummary[] | undefined = undefined;
  let newestUpdatedAt = -1;
  for (const query of queryClient.getQueryCache().getAll()) {
    if (
      !matchesCloudChatTaskQueryKey(query.queryKey, epicId, viewerUserId) ||
      !isCloudChatListData(query.state.data) ||
      query.state.dataUpdatedAt < newestUpdatedAt
    ) {
      continue;
    }
    newestUpdatedAt = query.state.dataUpdatedAt;
    newestChats = filterDeletedCloudChats(query.state.data.chats, deletions);
  }
  return newestChats;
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
export function buildRelocatedChatNode(
  tile: EpicArtifactRef,
  ownerHostId: string,
  preferredName: string | undefined,
): EpicArtifactRef {
  return {
    ...tile,
    instanceId: uuidv4(),
    hostId: ownerHostId,
    name:
      preferredName !== undefined && preferredName.length > 0
        ? preferredName
        : tile.name,
  };
}

function matchesStaleMovedChatTile(
  tile: EpicCanvasTileRef | undefined,
  args: {
    readonly chatId: string;
    readonly ownerHostId: string;
    readonly sourceHostId: string | null;
    readonly ownerUserId: string | undefined;
  },
): tile is EpicArtifactRef {
  if (
    tile?.type !== "chat" ||
    tile.id !== args.chatId ||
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
  readonly ownerHostId: string;
  readonly sourceHostId: string | null;
  readonly ownerUserId: string | undefined;
  readonly name: string | undefined;
}): boolean {
  const { epicId, ownerHostId, sourceHostId, name } = args;
  if (!isConcreteChatHostId(ownerHostId)) return false;
  if (sourceHostId !== null && sourceHostId === ownerHostId) return false;
  const state = useEpicCanvasStore.getState();
  let replaced = false;
  for (const tab of Object.values(state.tabsById)) {
    if (tab === undefined || tab.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (!matchesStaleMovedChatTile(tile, args)) continue;
        state.replacePublishedChatTileInTab(
          tab.tabId,
          pane.id,
          instanceId,
          buildRelocatedChatNode(tile, ownerHostId, name),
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
  if (canvas === undefined) return false;

  let replaced = false;
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (
        !matchesStaleMovedChatTile(tile, {
          chatId: node.id,
          ownerHostId: node.hostId,
          sourceHostId: null,
          ownerUserId: node.ownerUserId,
        }) ||
        resolveCurrentChatOwnerHostId({
          queryClient,
          epicId,
          chatId: tile.id,
          staleHostId: tile.hostId,
          ownerUserId: tile.ownerUserId ?? node.ownerUserId,
        }) !== node.hostId
      ) {
        continue;
      }
      store.replacePublishedChatTileInTab(
        tabId,
        pane.id,
        instanceId,
        buildRelocatedChatNode(tile, node.hostId, node.name),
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
      staleHostId: tile.hostId,
      ownerUserId: tile.ownerUserId,
    });
    if (ownerHostId === null) continue;
    replacements.set(
      instanceId,
      buildRelocatedChatNode(tile, ownerHostId, undefined),
    );
  }
  if (replacements.size === 0) return canvas;

  const tilesByInstanceId: Record<string, EpicCanvasTileRef> = {};
  const keptByBotKey = new Map<string, string>();
  const oldToNewId = new Map<string, string>();
  const droppedDuplicateIds = new Set<string>();

  // First keep tiles that did not move so a relocated stale duplicate yields
  // to an already-current tab in the same closed canvas.
  for (const [instanceId, tile] of Object.entries(canvas.tilesByInstanceId)) {
    if (tile === undefined || replacements.has(instanceId)) continue;
    tilesByInstanceId[instanceId] = tile;
    if (tile.type === "chat") {
      keptByBotKey.set(
        JSON.stringify([tile.id, tile.hostId, tile.ownerUserId ?? null]),
        instanceId,
      );
    }
  }

  for (const [oldInstanceId, replacement] of replacements) {
    if (replacement.type !== "chat") continue;
    const key = JSON.stringify([
      replacement.id,
      replacement.hostId,
      replacement.ownerUserId ?? null,
    ]);
    if (keptByBotKey.has(key)) {
      // Another pane or slot already holds the live tab for this bot; drop the
      // stale duplicate so no instanceId ever appears in two panes.
      droppedDuplicateIds.add(oldInstanceId);
      continue;
    }
    keptByBotKey.set(key, replacement.instanceId);
    tilesByInstanceId[replacement.instanceId] = replacement;
    oldToNewId.set(oldInstanceId, replacement.instanceId);
  }

  const remapIds = (ids: readonly string[]): string[] => {
    const next: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (droppedDuplicateIds.has(id)) continue;
      const mapped = oldToNewId.get(id) ?? id;
      if (seen.has(mapped)) continue;
      seen.add(mapped);
      next.push(mapped);
    }
    return next;
  };

  const remapLayoutNode = (node: TileLayoutNode): TileLayoutNode => {
    if (node.kind === "group") {
      return { ...node, children: node.children.map(remapLayoutNode) };
    }
    const nextTabs = remapIds(node.tabInstanceIds);
    const remapSingle = (id: string | null): string | null => {
      if (id === null || droppedDuplicateIds.has(id)) return null;
      return oldToNewId.get(id) ?? id;
    };
    const nextActive = remapSingle(node.activeTabId);
    const fallbackActive = nextTabs.length > 0 ? nextTabs[0] : null;
    return {
      ...node,
      tabInstanceIds: nextTabs,
      activeTabId: nextActive ?? fallbackActive,
      previewTabId: remapSingle(node.previewTabId),
      activationHistory: remapIds(node.activationHistory),
    };
  };

  return {
    ...canvas,
    root: canvas.root === null ? null : remapLayoutNode(canvas.root),
    tilesByInstanceId,
  };
}
