import {
  hashKey,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { ListCloudChatsResponseV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { cloudRowKeepsChatTileLive } from "@/lib/chats/unified-chat-list";
import { queryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

import {
  filterDeletedCloudChats,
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
 *
 * Assembled from the same builder `useHostQuery` uses (`queryKeys.hostMethod`)
 * plus that hook's declared `cacheKeyIdentity` - which the hook imports from
 * {@link cloudChatListCacheKeyIdentity} above, so the shared component has one
 * owner rather than two spellings agreed in prose.
 *
 * A key format agreed in prose is the classic fail-safe bug: both sides compile,
 * both sides look right, and the lookup silently answers "nothing" forever. The
 * agreement here is pinned by a test that mounts the real hook and then reads
 * the slot back through this builder - not by this comment.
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

/**
 * The difference in kind each listed chat was last read again for, by its list
 * and chat: a list that still holds the old kind after that read, as one from
 * before the change does, is not read again for every further delta.
 */
const kindDifferencesRead = new WeakMap<QueryClient, Map<string, string>>();

/**
 * Reads the viewer's list again when a record delta shows a collaborator's
 * chat other than the cached list holds it: removed, gone private, shared and
 * not yet listed, or once for each difference in kind. Only a mismatch reads it
 * again, and a read never sends a record delta, so a refetch settles it rather
 * than repeating.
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
  const list = queryClient.getQueryData<ListCloudChatsResponseV16>(
    cloudChatListQueryKey(args),
  );
  if (list === undefined) return;
  if (
    !listMissesRecordDelta(list, delta, args.viewerUserId) &&
    !showsUnreadKindDifference(queryClient, args, list, delta)
  )
    return;
  invalidateCloudChatList(queryClient, args);
}

/**
 * Whether the delta states another kind than the list does for the chat, a
 * difference the list was not read again for yet. A list or a delta that
 * states no kind shows none.
 */
function showsUnreadKindDifference(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
  },
  list: ListCloudChatsResponseV16,
  delta: ChatRecordDelta,
): boolean {
  if (delta.kind === "remove") return false;
  const { ownerUserId, chatId, chatKind } = delta.record;
  const listed = listedChat(list, ownerUserId, chatId)?.chatKind;
  if (
    ownerUserId === args.viewerUserId ||
    chatKind === undefined ||
    listed === undefined
  )
    return false;
  const read =
    kindDifferencesRead.get(queryClient) ?? new Map<string, string>();
  kindDifferencesRead.set(queryClient, read);
  const key = hashKey([...cloudChatListQueryKey(args), ownerUserId, chatId]);
  if (listed === chatKind) {
    read.delete(key);
    return false;
  }
  const difference = `${listed} to ${chatKind}`;
  if (read.get(key) === difference) return false;
  read.set(key, difference);
  return true;
}

function listedChat(
  list: ListCloudChatsResponseV16,
  ownerUserId: string,
  chatId: string,
): ListCloudChatsResponseV16["chats"][number] | undefined {
  return list.chats.find(
    (chat) =>
      chat.identity.ownerUserId === ownerUserId &&
      chat.identity.chatId === chatId,
  );
}

function listMissesRecordDelta(
  list: ListCloudChatsResponseV16,
  delta: ChatRecordDelta,
  viewerUserId: string,
): boolean {
  const owner =
    delta.kind === "upsert" ? delta.record.ownerUserId : delta.ownerUserId;
  if (owner === viewerUserId) return false;
  const chatId = delta.kind === "upsert" ? delta.record.chatId : delta.chatId;
  const row = listedChat(list, owner, chatId);
  if (delta.kind === "remove") return row !== undefined;
  if (row === undefined) return delta.record.visibility === "task";
  return row.visibility !== delta.record.visibility;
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
