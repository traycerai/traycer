import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  continuedChatTileToOpen,
  putChatInItsCopysTab,
} from "@/lib/canvas/tile-open/chat-open-gate";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import { chatTabStanding } from "@/lib/chats/known-chat-tile-owner";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const PUBLICATION_TARGETS_METHOD = "epic.listChatPublicationTargets" as const;

/** The open task's chats, as much of its handle as this asks. */
export interface ListedChats {
  readonly epicId: string;
  readonly store: {
    readonly getState: () => {
      readonly chats: { readonly byId: Readonly<Record<string, unknown>> };
    };
    readonly subscribe: (onChange: () => void) => () => void;
  };
}

/**
 * The chat of the open task that carried on under the cloud id `chatId`, or
 * `null`. Such an id is not a chat of its own: a link or a tab naming it means
 * the chat under its first id. Asked only for an id the task does not list.
 * `waiting` while the question is out: until then `null` does not mean the id
 * is no chat's second one. A failed lookup is not waiting.
 */
export function useContinuedChatFirstId(
  handle: ListedChats | null,
  chatId: string | null,
): { readonly firstId: string | null; readonly waiting: boolean } {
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
  return {
    firstId:
      query.data?.redirected.find((entry) => entry.publicationChatId === chatId)
        ?.chatId ?? null,
    // A lookup that is off, as when the host cannot be asked, stays pending.
    waiting: query.isEnabled && query.isPending,
  };
}

/**
 * Puts a chat tab opened under a chat's second id onto the chat itself, or,
 * beside another owner's tab, onto its copy: the chat is live under its first
 * id and published under the second. A tab known to be of another owner than
 * the task's chat of that first id stays as it is.
 */
export function useReopenContinuedChatTab(tab: {
  /** The second id, and the computer and owner the tab names for the chat. */
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | undefined;
  readonly isCopy: boolean;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}): void {
  const { chatId, hostId, ownerUserId, isCopy } = tab;
  const { viewTabId, paneId, instanceId } = tab;
  const handle = useMaybeOpenEpicHandle();
  const { firstId } = useContinuedChatFirstId(handle, chatId);
  useEffect(() => {
    if (handle === null || firstId === null) return;
    const chats = handle.store.getState().chats.byId;
    if (!Object.hasOwn(chats, firstId)) return;
    const chat = chats[firstId];
    const source = { epicId: handle.epicId, chatId, hostId, instanceId };
    const isOfThisChat = isCopy
      ? ownerUserId === chat.userId
      : chatTabStanding({ ...source, ownerUserId }, chat.userId ?? "") !==
        "other";
    if (!isOfThisChat) return;
    const tile = makeChatOpenTileRef({
      taskId: handle.epicId,
      chatId: firstId,
      name: chat.title,
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
      ownerIsUnreachable: false,
      ownerRefusesStore: false,
      sessionHostId: handle.hostId,
    });
    if (isCopy) {
      putChatInItsCopysTab({
        tabId: viewTabId,
        paneId,
        copyInstanceId: instanceId,
        chat: tile,
      });
      return;
    }
    useEpicCanvasStore.getState().replaceTileInTab(
      viewTabId,
      paneId,
      instanceId,
      continuedChatTileToOpen({
        tabId: viewTabId,
        node: tile,
        ownerUserId: chat.userId,
        fresh: false,
        publishedChatId: chatId,
      }),
    );
  }, [
    handle,
    firstId,
    chatId,
    hostId,
    ownerUserId,
    isCopy,
    viewTabId,
    paneId,
    instanceId,
  ]);
}
