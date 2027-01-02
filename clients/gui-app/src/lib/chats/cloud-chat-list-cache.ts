import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  hashKey,
  type QueryCache,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  CloudChatSummaryV16,
  ListCloudChatsResponseV16,
  ListCloudChatsResponseV17,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  cloudChatRowKey,
  cloudRowKeepsChatTileLive,
} from "@/lib/chats/unified-chat-list";
import { invalidateAfterRead } from "@/lib/query/invalidate-after-read";
import { hostQueryKeys, queryKeys } from "@/lib/query-keys";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

import {
  filterDeletedCloudChats,
  type CloudChatDeletions,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * The `epic.listCloudChats` answer, read WITHOUT a React observer.
 *
 * `useCloudChatList` (`hooks/chats/use-cloud-chat-queries.ts`) is the only thing
 * that ever fetches this list, and every React consumer reads it through that
 * hook. This module exists for the one consumer that has no hooks at all: the
 * imperative back/forward navigation path, which must decide whether a closed
 * chat tile is worth restoring while it is halfway through a synchronous
 * `history.go`. It cannot mount an observer, it cannot await a fetch, and it
 * cannot be handed the answer as a prop.
 *
 * So it reads the cache the hook has already filled. That is not a second
 * fetcher and not a second source of truth - a surface that never mounted the
 * hook simply has no entry, which is a case this module REPORTS rather than
 * papers over.
 */

const LIST_CLOUD_CHATS_METHOD = "epic.listCloudChats" as const;

const EMPTY_CHAT_ID_SET: ReadonlySet<string> = new Set<string>();

/**
 * The `cacheKeyIdentity` `useCloudChatList` declares, as its ONE owner.
 *
 * `useHostQuery` appends this to its own base key, and `cloudChatListQueryKey`
 * below appends it to the same base rebuilt imperatively - so the identity
 * component must have exactly one spelling, consumed by both sides, or the two
 * keys drift apart at a seam no type checker watches. The viewer rides every
 * cloud-chat key because these responses are ACL-filtered per viewer: two
 * viewers on one installation have different correct answers, so a reader that
 * dropped the viewer component would happily serve one account's chats to the
 * other.
 */
export function cloudChatListCacheKeyIdentity(
  viewerUserId: string,
): ReadonlyArray<string> {
  return [viewerUserId];
}

/**
 * The exact cache slot `useCloudChatList` writes.
 * Share the hook's key builder and viewer identity to avoid silent cache
 * misses. A test mounts the real hook and reads its slot through this key.
 */
export function cloudChatListQueryKey(args: {
  readonly hostId: string | null;
  readonly viewerUserId: string;
  readonly taskId: string;
}): QueryKey {
  return [
    ...queryKeys.hostMethod<HostRpcRegistry, typeof LIST_CLOUD_CHATS_METHOD>(
      args.hostId,
      LIST_CLOUD_CHATS_METHOD,
      { taskId: args.taskId },
    ),
    ...cloudChatListCacheKeyIdentity(args.viewerUserId),
  ];
}

/**
 * Reads the viewer's list again: after a write whose answer does not carry the
 * rows it changed, and when a record shows a collaborator's chat the list
 * holds differently. Nothing for a request that cannot be formed.
 */
export function invalidateCloudChatList(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
  },
): void {
  if (args.hostId === null || args.viewerUserId.length === 0) return;
  void queryClient.invalidateQueries({
    queryKey: cloudChatListQueryKey(args),
  });
}

/** The cached answer, with what this app noted beside it. */
export interface CachedCloudChatList extends ListCloudChatsResponseV17 {
  /**
   * The place a delta last stated for each chat it holds in another one. Only
   * the answer of the read this starts takes these over: any other answer drops
   * them, and they go with the cache entry.
   */
  readonly statedPlaces?: Map<string, string>;
  /** The answer itself: what is written over `chats` meanwhile is not in it. */
  readonly lastRead?: CloudChatListRead;
}

interface CloudChatListRead {
  readonly chats: readonly CloudChatSummaryV16[];
  /**
   * The newest task session there was as it was asked for. The key names no
   * session, so an answer outlives the opening of the task it is of.
   */
  readonly askedIn: number;
  /**
   * How many reads of the entry had failed by then. A write to the entry clears
   * its error, but not its `errorUpdateCount`.
   */
  readonly failuresBefore: number;
}

/** What a chat is, what it stands under, and the bot of a thread. */
function placeOf(
  chat: Pick<CloudChatSummaryV16, "chatKind" | "parentChatId" | "threadOf">,
): string {
  return JSON.stringify([
    chat.chatKind ?? null,
    chat.parentChatId,
    chat.threadOf ?? null,
  ]);
}

const reviewNoticeFacts = new WeakMap<QueryKey, Map<string, string>>();
const MAX_REVIEW_NOTICE_FACTS = 1_000;

function reviewNoticeChanged(
  queryKey: QueryKey,
  delta: ChatRecordDelta,
): boolean {
  const row = delta.kind === "upsert" ? delta.record : delta;
  const key = hashKey([row.ownerUserId, row.originHostId, row.chatId]);
  const held = reviewNoticeFacts.get(queryKey) ?? new Map<string, string>();
  if (delta.kind === "remove") {
    held.delete(key);
    return true;
  }
  // Compare stream facts across notices, since the dialog cannot say what a
  // read on its way already saw.
  const value = hashKey([
    { ...delta.record, head: undefined, revision: undefined },
  ]);
  if (held.get(key) === value) return false;
  if (held.size >= MAX_REVIEW_NOTICE_FACTS) held.clear();
  held.set(key, value);
  reviewNoticeFacts.set(queryKey, held);
  return true;
}

/**
 * Reads the viewer's list again when a record delta shows a collaborator's
 * chat other than the cached list holds it: removed, gone private, shared and
 * not yet listed, or once for each difference in place. Only a mismatch reads
 * it again, or a place that a read on its way can be behind, and a read never
 * sends a record delta, so a refetch settles it rather than repeating.
 */
export function invalidateCloudChatListOnRecordDelta(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
  },
  delta: ChatRecordDelta,
): void {
  if (args.hostId === null || args.viewerUserId.length === 0) return;
  const { ownerUserId } = delta.kind === "upsert" ? delta.record : delta;
  const prefix = cloudChatListQueryKey(args);
  for (const [
    queryKey,
    list,
  ] of queryClient.getQueriesData<CachedCloudChatList>({
    queryKey: prefix,
  })) {
    const privateReview = queryKey.length > prefix.length;
    const refresh = () =>
      privateReview
        ? invalidateAfterRead(queryClient, queryKey)
        : queryClient.invalidateQueries({ queryKey, exact: true });
    if (privateReview) {
      const changed = reviewNoticeChanged(queryKey, delta);
      if (queryClient.isFetching({ queryKey, exact: true }) > 0) {
        if (changed) void refresh();
        continue;
      }
    }
    if (ownerUserId === args.viewerUserId) continue;
    if (list !== undefined) {
      refreshCloudChatEntryOnRecordDelta(
        queryClient,
        { queryKey, list },
        delta,
        refresh,
      );
    } else if (privateReview) {
      void refresh();
    }
  }
}

function refreshCloudChatEntryOnRecordDelta(
  queryClient: QueryClient,
  {
    queryKey,
    list,
  }: { readonly queryKey: QueryKey; readonly list: CachedCloudChatList },
  delta: ChatRecordDelta,
  refresh: () => Promise<void>,
): void {
  const { ownerUserId, chatId } =
    delta.kind === "upsert" ? delta.record : delta;
  const row = list.chats.find(
    (chat) =>
      chat.identity.ownerUserId === ownerUserId &&
      chat.identity.chatId === chatId,
  );
  if (rowMissesRecordDelta(row, delta)) {
    void refresh();
    return;
  }
  if (row === undefined || delta.kind !== "upsert") return;
  const { record } = delta;
  // Without a kind, on either side, only the parent is stated.
  const stated = placeOf(
    record.chatKind === undefined || row.chatKind === undefined
      ? { ...row, parentChatId: record.parentChatId }
      : record,
  );
  const statedPlaces = list.statedPlaces ?? new Map<string, string>();
  const rowKey = cloudChatRowKey(row.identity);
  if (stated === (statedPlaces.get(rowKey) ?? placeOf(row))) return;
  statedPlaces.set(rowKey, stated);
  // A read on its way can still bring the place from before it went back.
  const isBeingRead = queryClient.isFetching({ queryKey, exact: true }) > 0;
  if (stated !== placeOf(row) || isBeingRead)
    readForPlaces(queryClient, queryKey, statedPlaces, refresh);
}

function rowMissesRecordDelta(
  row: CloudChatSummaryV16 | undefined,
  delta: ChatRecordDelta,
): boolean {
  if (delta.kind === "remove") return row !== undefined;
  if (row === undefined) return delta.record.visibility === "task";
  return row.visibility !== delta.record.visibility;
}

/** Reads the list again, and keeps with the answer the places it still lacks. */
function readForPlaces(
  queryClient: QueryClient,
  queryKey: QueryKey,
  statedPlaces: Map<string, string>,
  refresh: () => Promise<void>,
): void {
  // The entry that is read, never one put in its place meanwhile.
  const query = queryClient
    .getQueryCache()
    .find<CachedCloudChatList>({ queryKey, exact: true });
  const keep = (): void => {
    const list = query?.state.data;
    if (query === undefined || list === undefined) return;
    for (const [rowKey, stated] of statedPlaces) {
      const row = list.chats.find(
        (chat) => cloudChatRowKey(chat.identity) === rowKey,
      );
      if (row === undefined || placeOf(row) === stated)
        statedPlaces.delete(rowKey);
    }
    if (list.statedPlaces === undefined && statedPlaces.size > 0)
      query.setState({ data: { ...list, statedPlaces } });
  };
  keep();
  void refresh().then(keep);
}

/**
 * The signed-in viewer, for the caller that cannot use `useCloudChatViewerId`.
 *
 * Same store, same field, same `""`-means-unresolved convention as that hook -
 * restated here only because this file's caller is not a component.
 */
export function cloudChatViewerIdSnapshot(): string {
  return useAuthStore.getState().contextMetadata?.userId ?? "";
}

/**
 * Whether the cloud's list of the task has answered this session, which one
 * that can never answer has not: the imperative twin of the list query's
 * `isSuccess` in a session the cloud vouches for. An answer from before the
 * cloud stopped doing so counts for nothing.
 */
export function cloudChatListAnswered(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
  },
): boolean {
  return (
    authorizesCloudCapability(useAuthStore.getState().status) &&
    queryClient.getQueryState(cloudChatListQueryKey(args))?.status === "success"
  );
}

/**
 * The viewer's own cloud chat ids under `taskId`, or `null` when this cache
 * holds no answer that may be ACTED ON.
 *
 * That distinction is the whole point, and it is the imperative twin of
 * `cloudChatListAuthorizesRecordSweep`. "No cloud row for this chat" is only
 * evidence of deletion once the list has actually answered: an in-flight or
 * transiently failed list reports every chat as absent, and a caller that reads
 * that as "deleted" destroys exactly the never-adopted chats the cloud-known
 * exemption exists to keep.
 *
 * - a SET - the list answered, or will never answer, so membership is evidence
 * - `null` - pending, never requested, or failed in a way a retry could fix
 *
 * The two arms that produce a set:
 * 1. success - the rows themselves, filtered to the viewer's own.
 * 2. `E_HOST_UNSUPPORTED` - an older host will keep answering that forever,
 *    there are no cloud rows to consult through it, and policing on local
 *    records alone is that host's correct pre-cloud-list behavior.
 *
 * A request that cannot even be formed (no host, no viewer, no task) is `null`,
 * NOT an empty set. "Nothing could ask" and "the cloud lists nothing" are
 * different facts, and only the second is evidence: an unresolved host binding
 * or a sign-in still settling is a boot-order state a retry fixes, exactly the
 * `null` contract above - while an empty SET here would let a transient race
 * authorize the caller's permanent discard.
 *
 * Only rows that prove a tile bound to `hostId` names an existing chat
 * (`cloudRowKeepsChatTileLive`), matching the open-tile record gates: `chatId`
 * is host-minted and the list carries collaborators' rows too, so an id-only set
 * would let another host's unrelated row vouch for a chat of the viewer's that
 * is genuinely gone.
 */
export function readCloudKnownChatIds(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
  },
): ReadonlySet<string> | null {
  if (
    args.hostId === null ||
    args.viewerUserId.length === 0 ||
    args.taskId.length === 0
  ) {
    return null;
  }
  const state = queryClient.getQueryState<
    ListCloudChatsResponseV16,
    HostRpcError
  >(cloudChatListQueryKey(args));
  if (state === undefined) return null;
  if (state.status === "error") {
    return state.error !== null && isUnservedMethodCode(state.error.code)
      ? EMPTY_CHAT_ID_SET
      : null;
  }
  if (state.status !== "success" || state.data === undefined) return null;
  const hostId = args.hostId;
  return new Set(
    filterDeletedCloudChats(state.data.chats, useCloudChatDeletions.getState())
      .filter((chat) => cloudRowKeepsChatTileLive(chat, hostId))
      .map((chat) => chat.identity.chatId),
  );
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

export function matchesCloudChatTaskQueryKey(
  key: readonly unknown[],
  epicId: string,
  viewerUserId: string,
): boolean {
  if (!hostQueryKeys.matchesMethodOnAnyHost(key, "epic.listCloudChats")) {
    return false;
  }
  const paramsIndex = key[1] === LIST_CLOUD_CHATS_METHOD ? 2 : 3;
  // Move owns its review inventory. Only ordinary list slots feed shared
  // navigation, chat ownership, and marks.
  if (key.length !== paramsIndex + 2) return false;
  const params = key[paramsIndex];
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

interface CloudChatLists {
  readonly first: readonly CloudChatSummaryV16[] | undefined;
  readonly byHost: ReadonlyMap<string, readonly CloudChatSummaryV16[]>;
}

const listSnapshotsByCache = new WeakMap<
  QueryCache,
  Map<string, CloudChatLists>
>();

function cloudChatSnapshots(cache: QueryCache): Map<string, CloudChatLists> {
  const existing = listSnapshotsByCache.get(cache);
  if (existing !== undefined) return existing;
  const lists = new Map<string, CloudChatLists>();
  cache.subscribe((event) => {
    const key: unknown = event.query.queryKey;
    if (
      (event.type === "added" ||
        event.type === "removed" ||
        event.type === "updated") &&
      Array.isArray(key) &&
      hostQueryKeys.matchesMethodOnAnyHost(key, LIST_CLOUD_CHATS_METHOD)
    ) {
      lists.clear();
    }
  });
  listSnapshotsByCache.set(cache, lists);
  return lists;
}

function latestCloudChatLists(
  cache: QueryCache,
  taskId: string,
  viewerId: string,
): CloudChatLists {
  const snapshots = cloudChatSnapshots(cache);
  const key = JSON.stringify([taskId, viewerId]);
  const previous = snapshots.get(key);
  if (previous !== undefined) return previous;

  const byHost = new Map<string, readonly CloudChatSummaryV16[]>();
  let first: readonly CloudChatSummaryV16[] | undefined;
  let freshest = -Infinity;
  for (const query of cache.getAll()) {
    if (!matchesCloudChatTaskQueryKey(query.queryKey, taskId, viewerId))
      continue;
    const { data, dataUpdatedAt } = query.state;
    if (dataUpdatedAt < freshest || !isCloudChatListData(data)) continue;
    if (dataUpdatedAt > freshest) {
      freshest = dataUpdatedAt;
      first = data.chats;
      byHost.clear();
    }
    const host = query.queryKey[1];
    if (
      typeof host === "string" &&
      host !== LIST_CLOUD_CHATS_METHOD &&
      !byHost.has(host)
    ) {
      byHost.set(host, data.chats);
    }
  }
  const found = { first, byHost };
  snapshots.set(key, found);
  return found;
}

/** The freshest list wins, with the preferred host and app host breaking ties. */
function cloudChatListSnapshot(
  queryClient: QueryClient,
  taskId: string,
  preferredHostId: string | null,
): readonly CloudChatSummaryV16[] | undefined {
  if (!hasQueryClientCache(queryClient)) return undefined;
  const { first, byHost } = latestCloudChatLists(
    queryClient.getQueryCache(),
    taskId,
    cloudChatViewerIdSnapshot(),
  );
  return (
    byHost.get(preferredHostId ?? "") ??
    byHost.get(readEffectiveHostIdSnapshot() ?? "") ??
    first
  );
}

export function readCachedCloudChatsForTask(
  queryClient: QueryClient,
  epicId: string,
  preferredHostId: string | null,
): readonly CloudChatSummaryV16[] | undefined {
  const chats = cloudChatListSnapshot(queryClient, epicId, preferredHostId);
  return chats === undefined
    ? undefined
    : filterDeletedCloudChats(chats, useCloudChatDeletions.getState());
}

export interface ListedChatAddress {
  readonly taskId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
  readonly chatId: string;
}

function listedChatKey(address: ListedChatAddress): string {
  return JSON.stringify([
    address.taskId,
    address.ownerUserId,
    address.ownerHostId,
    address.chatId,
  ]);
}

const idsByList = new WeakMap<
  readonly CloudChatSummary[],
  {
    readonly deleted: CloudChatDeletions;
    readonly ids: ReadonlyMap<string, string>;
  }
>();

/** Index each immutable row snapshot once for its current deletion view. */
export function statedPublicIdFromList(
  chats: readonly CloudChatSummary[] | undefined,
  address: ListedChatAddress,
): string | null {
  if (chats === undefined || chats.length === 0) return null;
  const deletionView = useCloudChatDeletions.getState();
  let index = idsByList.get(chats);
  if (index?.deleted !== deletionView) {
    const ids = new Map<string, string>();
    for (const row of filterDeletedCloudChats(chats, deletionView)) {
      if (!("publicId" in row) || typeof row.publicId !== "string") continue;
      const key = listedChatKey({
        ...row.identity,
        ownerHostId: row.ownerHostId,
      });
      if (!ids.has(key)) ids.set(key, row.publicId);
    }
    index = { deleted: deletionView, ids };
    idsByList.set(chats, index);
  }
  return index.ids.get(listedChatKey(address)) ?? null;
}

export function readCachedCloudChatPublicId(
  queryClient: QueryClient,
  address: ListedChatAddress,
): string | null {
  return statedPublicIdFromList(
    cloudChatListSnapshot(queryClient, address.taskId, address.ownerHostId),
    address,
  );
}
