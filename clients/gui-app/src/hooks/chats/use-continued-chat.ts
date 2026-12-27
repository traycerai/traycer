import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  chatPlaceNow,
  putChatInItsCopysTab,
} from "@/lib/canvas/tile-open/chat-open-gate";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import type { ChatPublication } from "@/lib/chats/chat-publication";
import { chatTabStanding } from "@/lib/chats/known-chat-tile-owner";
import { PUBLICATION_TARGETS_METHOD } from "@/lib/chats/chat-publication-answers";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** The open task's chats, as much of its handle as this asks. */
export interface ListedChats {
  readonly epicId: string;
  /** The computer that serves the task. */
  readonly hostId: string;
  readonly store: {
    readonly getState: () => {
      readonly chats: { readonly byId: Readonly<Record<string, unknown>> };
    };
    readonly subscribe: (onChange: () => void) => () => void;
  };
}

/** A chat of the viewer's own, by its first id on the computer it lives on. */
export interface ContinuedChat {
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly chatId: string;
  /** Its second id, which its copy is under. */
  readonly publicationChatId: string;
}

/**
 * The chat that carried on under the cloud id `chatId`, or `null`. Such an id
 * is not a chat of its own: a link or a tab naming it means the chat under its
 * first id. Asked only for an id the task does not list, of the computer that
 * serves the task, which answers for the viewer's chats on it alone: the task
 * can list another chat under that first id.
 * `waiting` while the question is out: until then `null` does not mean the id
 * is no chat's second one. A failed lookup is not waiting.
 */
export function useContinuedChat(
  handle: ListedChats | null,
  chatId: string | null,
): { readonly chat: ContinuedChat | null; readonly waiting: boolean } {
  const client = useEpicSessionHostClient();
  const viewerUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? "",
  );
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const readListed = useCallback((): string => {
    if (handle === null || chatId === null) return "";
    const chats = handle.store.getState().chats.byId;
    if (Object.hasOwn(chats, chatId)) return "";
    return Object.keys(chats).sort().join("\n");
  }, [handle, chatId]);
  const listed = useSyncExternalStore(subscribe, readListed, readListed);
  const epicId = handle?.epicId ?? "";
  const hostId = handle?.hostId ?? null;
  const params = useMemo(
    () => ({ epicId, chatIds: listed.length === 0 ? [] : listed.split("\n") }),
    [epicId, listed],
  );
  const query = useHostQuery<
    HostRpcRegistry,
    typeof PUBLICATION_TARGETS_METHOD
  >({
    cacheKeyIdentity: [viewerUserId],
    client,
    method: PUBLICATION_TARGETS_METHOD,
    params,
    options: { enabled: listed.length > 0 && viewerUserId.length > 0 },
  });
  const firstId =
    query.data?.redirected.find((entry) => entry.publicationChatId === chatId)
      ?.chatId ?? null;
  const chat = useMemo(
    () =>
      firstId === null || hostId === null || chatId === null
        ? null
        : {
            ownerUserId: viewerUserId,
            hostId,
            chatId: firstId,
            publicationChatId: chatId,
          },
    [firstId, hostId, viewerUserId, chatId],
  );
  return {
    chat,
    // A lookup that is off, as when the host cannot be asked, stays pending.
    waiting: query.isEnabled && query.isPending,
  };
}

/**
 * Puts a chat tab opened under a chat's second id onto the chat itself, or,
 * beside another owner's tab, onto its copy: the chat is live under its first
 * id and published under the second. A tab of another computer's chat, or one
 * known to be of another owner, stays as it is, and so does any where the task
 * lists another owner's chat in this one's place.
 */
export function useReopenContinuedChatTab(tab: {
  /** The second id, and the computer and owner the tab names for the chat. */
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | undefined;
  readonly name: string;
  readonly isCopy: boolean;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}): void {
  const { chatId, hostId, ownerUserId, name, isCopy } = tab;
  const { viewTabId, paneId, instanceId } = tab;
  const handle = useMaybeOpenEpicHandle();
  const { chat } = useContinuedChat(handle, chatId);
  useEffect(() => {
    if (handle === null || chat === null || chat.hostId !== hostId) return;
    if (isListedAsAnothers(handle.store.getState(), chat)) return;
    const source = { epicId: handle.epicId, chatId, hostId, instanceId };
    if (
      !isCopy &&
      chatTabStanding({ ...source, ownerUserId }, chat.ownerUserId) === "other"
    )
      return;
    const requested = makeChatOpenTileRef({
      taskId: handle.epicId,
      chatId: chat.chatId,
      name: continuedChatTitle(handle.store.getState(), chat) ?? name,
      ownerHostId: chat.hostId,
      ownerUserId: chat.ownerUserId,
      ownerIsUnreachable: false,
      ownerRefusesStore: false,
      sessionHostId: chat.hostId,
    });
    if (isCopy) {
      putChatInItsCopysTab({
        tabId: viewTabId,
        copyInstanceId: instanceId,
        chat: requested.node,
        chatOwnerUserId: chat.ownerUserId,
      });
      return;
    }
    const placement = chatPlaceNow({
      ...requested,
      publication: publicationOf(chat),
      tabId: viewTabId,
      fresh: false,
    });
    if (placement !== null)
      useEpicCanvasStore
        .getState()
        .replaceTileInTab(viewTabId, paneId, instanceId, placement.tile);
  }, [
    handle,
    chat,
    chatId,
    hostId,
    ownerUserId,
    name,
    isCopy,
    viewTabId,
    paneId,
    instanceId,
  ]);
}

/**
 * Whether the task lists another owner's chat, and not `chat`, at its first id
 * on its computer. A live tab there would show theirs.
 */
export function isListedAsAnothers(
  state: Pick<OpenEpicState, "chats" | "chatRecordRefs">,
  chat: ContinuedChat,
): boolean {
  const { chatId, hostId, ownerUserId } = chat;
  const listed = recordedChatOwner(state, { id: chatId, hostId });
  return listed !== null && listed !== ownerUserId;
}

/** Its second id, as the answer that found the chat by it has told. */
export function publicationOf(chat: ContinuedChat): ChatPublication {
  return { kind: "known", chatId: chat.publicationChatId };
}

/**
 * The title the task lists `chat` under. `null` where the row under its first
 * id is another chat's.
 */
export function continuedChatTitle(
  state: Pick<OpenEpicState, "chats">,
  chat: ContinuedChat,
): string | null {
  const { byId } = state.chats;
  if (!Object.hasOwn(byId, chat.chatId)) return null;
  const { hostId, userId, title } = byId[chat.chatId];
  return userId === chat.ownerUserId && (hostId ?? chat.hostId) === chat.hostId
    ? title
    : null;
}
