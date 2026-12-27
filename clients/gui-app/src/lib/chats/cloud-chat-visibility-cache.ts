import type { QueryClient } from "@tanstack/react-query";
import type {
  CloudChatSummary,
  CloudChatVisibility,
} from "@traycer/protocol/host/epic/cloud-chat";
import type {
  CloudChatSummaryV16,
  CloudChatSummaryV17,
  ListCloudChatsResponseV17,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { publicIdOfHeldChat } from "@/lib/chats/held-chat-public-id";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { cloudChatQueryKeys } from "@/lib/query-keys/cloud-chat-query-keys";

function sameCloudChatIdentity(
  left: CloudChatSummary,
  right: CloudChatSummary,
): boolean {
  return (
    left.identity.taskId === right.identity.taskId &&
    left.identity.ownerUserId === right.identity.ownerUserId &&
    left.identity.chatId === right.identity.chatId
  );
}

/**
 * A returned row lands over the listed one rather than replacing it: an older
 * host answers a flip with the base summary, and the list's own facts (what
 * the chat is, whose thread) must survive that.
 */
function upsertCloudChat(
  chats: readonly CloudChatSummaryV17[],
  chat: CloudChatSummaryV16,
  taskId: string,
): CloudChatSummaryV17[] {
  const index = chats.findIndex((row) => sameCloudChatIdentity(row, chat));
  if (index === -1) {
    const publicId =
      chat.identity.taskId === taskId
        ? publicIdOfHeldChat(
            {
              taskId,
              ownerUserId: chat.identity.ownerUserId,
              ownerHostId: chat.ownerHostId,
              chatId: chat.identity.chatId,
            },
            undefined,
          )
        : null;
    return [...chats, { ...chat, publicId }];
  }
  return chats.map((row, rowIndex) =>
    rowIndex === index ? { ...row, ...chat } : row,
  );
}

/**
 * Fold the rows a visibility flip returned into the viewer's
 * `epic.listCloudChats` cache in one write, so a bot and every thread and
 * worker its flip moved update in the same render. Identity is the triple —
 * `chatId` alone is not unique under a task.
 */
export function reconcileCloudChatSummary(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
    readonly chats: readonly CloudChatSummaryV16[];
  },
): void {
  if (args.hostId === null || args.viewerUserId.length === 0) return;
  queryClient.setQueryData<ListCloudChatsResponseV17>(
    cloudChatListQueryKey({
      hostId: args.hostId,
      viewerUserId: args.viewerUserId,
      taskId: args.taskId,
    }),
    (previous) => {
      if (previous === undefined) return previous;
      return {
        ...previous,
        chats: args.chats.reduce(
          (chats, chat) => upsertCloudChat(chats, chat, args.taskId),
          previous.chats,
        ),
      };
    },
  );
}

/**
 * Apply a sharing-default write to the viewer's list: the task's default,
 * where the list states one, and with `applyToExisting` every row the viewer
 * owns, which takes the written visibility in both directions.
 */
export function applyCloudChatSharingDefault(
  queryClient: QueryClient,
  args: {
    readonly hostId: string | null;
    readonly viewerUserId: string;
    readonly taskId: string;
    readonly visibility: CloudChatVisibility;
    readonly applyToExisting: boolean;
  },
): void {
  if (args.hostId === null || args.viewerUserId.length === 0) return;
  queryClient.setQueryData<ListCloudChatsResponseV17>(
    cloudChatListQueryKey({
      hostId: args.hostId,
      viewerUserId: args.viewerUserId,
      taskId: args.taskId,
    }),
    (previous) => {
      if (previous === undefined) return previous;
      return {
        ...previous,
        ...(previous.sharingDefault === undefined
          ? {}
          : { sharingDefault: args.visibility }),
        chats: previous.chats.map((chat) =>
          args.applyToExisting && chat.isOwnedByViewer
            ? {
                ...chat,
                visibility: args.visibility,
                ...ownVisibilityAfterDefault(chat, args.visibility),
              }
            : chat,
        ),
      };
    },
  );
}

/**
 * Where the server keeps each row's own choice, Share all clears every one,
 * and Make all private sets the bots' and leaves their threads' and workers',
 * so sharing one bot again brings back only what was shared under it.
 */
function ownVisibilityAfterDefault(
  chat: CloudChatSummaryV16,
  visibility: CloudChatVisibility,
): { readonly ownVisibility?: CloudChatVisibility } {
  if (chat.ownVisibility === undefined) return {};
  if (visibility === "task") return { ownVisibility: "task" };
  return chat.chatKind === "bot" ? { ownVisibility: "private" } : {};
}

/**
 * Drop every cloud-chat READ keyed for this viewer on this host (assembled
 * chat, payload bytes). The list itself is a `useHostQuery` key and is
 * updated by {@link reconcileCloudChatSummary} /
 * {@link applyCloudChatSharingDefault} rather than this prefix.
 */
export function invalidateCloudChatViewerScope(
  queryClient: QueryClient,
  hostId: string | null,
  viewerUserId: string,
): void {
  if (hostId === null || viewerUserId.length === 0) return;
  void queryClient.invalidateQueries({
    queryKey: cloudChatQueryKeys.scope(hostId, viewerUserId),
  });
}
