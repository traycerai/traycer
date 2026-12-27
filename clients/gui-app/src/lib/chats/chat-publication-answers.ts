import type { Query, QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { queryKeys } from "@/lib/query-keys";

export const PUBLICATION_TARGETS_METHOD =
  "epic.listChatPublicationTargets" as const;

/** The newest answer naming this chat, within its host, task and viewer. */
export function readCachedChatPublicationId(
  queryClient: QueryClient,
  hostId: string | null,
  epicId: string,
  chat: { readonly chatId: string; readonly viewerUserId: string | null },
): string | null {
  if (
    hostId === null ||
    chat.viewerUserId === null ||
    chat.viewerUserId.length === 0
  )
    return null;
  const entries = queryClient.getQueryCache().findAll({
    queryKey: [
      ...queryKeys.hostMethodScope(hostId, PUBLICATION_TARGETS_METHOD),
      { epicId },
    ],
    predicate: (entry) => entry.queryKey[4] === chat.viewerUserId,
  });
  let publicationChatId: string | null = null;
  let newestAnswer = -1;
  for (const entry of entries) {
    if (entry.state.dataUpdatedAt < newestAnswer) continue;
    const data = queryClient.getQueryData<
      ResponseOfMethod<HostRpcRegistry, typeof PUBLICATION_TARGETS_METHOD>
    >(entry.queryKey);
    const redirect = data?.redirected.find((row) => row.chatId === chat.chatId);
    if (redirect === undefined) continue;
    newestAnswer = entry.state.dataUpdatedAt;
    publicationChatId = redirect.publicationChatId;
  }
  return publicationChatId;
}

/**
 * Whether the viewer's chat on `hostId` is known to be published under a second
 * id. What bears its first id on another computer is then another chat.
 * `ownerUserId` is whose the chat is said to be, `undefined` for nobody.
 */
export function publishedUnderAnotherId(
  queryClient: QueryClient,
  hostId: string,
  epicId: string,
  chat: {
    readonly chatId: string;
    readonly ownerUserId: string | undefined;
    readonly viewerUserId: string | null;
  },
): boolean {
  const { ownerUserId, viewerUserId } = chat;
  return (
    (ownerUserId === undefined || ownerUserId === viewerUserId) &&
    readCachedChatPublicationId(queryClient, hostId, epicId, chat) !== null
  );
}

/**
 * The id `chat` is published under as its computer `hostId` last answered, its
 * own where that answer covers the chat and names no other; `null` where no
 * answer does. A second id is for good, so any answer that names one counts.
 */
export function readChatPublicationAnswer(
  queryClient: QueryClient,
  hostId: string,
  epicId: string,
  chat: { readonly chatId: string; readonly viewerUserId: string },
): string | null {
  const secondId = readCachedChatPublicationId(
    queryClient,
    hostId,
    epicId,
    chat,
  );
  if (secondId !== null) return secondId;
  const covered = queryClient.getQueryCache().findAll({
    queryKey: [
      ...queryKeys.hostMethodScope(hostId, PUBLICATION_TARGETS_METHOD),
      { epicId },
    ],
    predicate: (entry) =>
      entry.queryKey[4] === chat.viewerUserId &&
      entry.state.data !== undefined &&
      !entry.state.isInvalidated &&
      answerCovers(entry, chat.chatId),
  });
  return covered.length === 0 ? null : chat.chatId;
}

/**
 * Whether `entry` was asked about `chatId`. The one asked for every chat of
 * the task names none in its key, and is partial until the task's list is in.
 */
function answerCovers(entry: Query, chatId: string): boolean {
  const params = entry.queryKey[3];
  const data = entry.state.data;
  if (
    typeof params !== "object" ||
    params === null ||
    !("chatIds" in params) ||
    !Array.isArray(params.chatIds) ||
    typeof data !== "object" ||
    data === null
  )
    return false;
  return params.chatIds.length === 0
    ? "chatIdsAuthoritative" in data && data.chatIdsAuthoritative === true
    : params.chatIds.includes(chatId);
}

/**
 * Asks `hostId` once for the id one chat is published under, for an open that
 * has to know. Presses at the same time share the one request.
 */
export async function fetchChatPublicationId(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry>,
  chat: {
    readonly hostId: string;
    readonly epicId: string;
    readonly chatId: string;
    readonly viewerUserId: string;
  },
): Promise<string> {
  const { hostId, epicId, chatId, viewerUserId } = chat;
  const params = { epicId, chatIds: [chatId] };
  const { redirected } = await queryClient.fetchQuery({
    queryKey: [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        typeof PUBLICATION_TARGETS_METHOD
      >(hostId, PUBLICATION_TARGETS_METHOD, params),
      viewerUserId,
    ],
    queryFn: () => client.request(PUBLICATION_TARGETS_METHOD, params),
    retry: false,
  });
  return (
    redirected.find((row) => row.chatId === chatId)?.publicationChatId ?? chatId
  );
}
