import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatPowers, type ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * The powers of the task's chat `chatId` on `hostId`, the host the caller
 * reads it on, from its row and the chat migration's current result on the
 * status lane bound to `laneHostId`.
 *
 * The task's rows hold one chat per id, so a chat with the same id on another
 * host can hold that slot; its reason is not this chat's. A chat the task
 * holds no row for on `hostId` keeps today's powers, unless the result names
 * it set aside: that is decided by the lists alone, and a host mints its chat
 * ids, so a set-aside name with this id on the lane's host is this chat.
 */
export function chatPowersIn(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
  laneHostId: string | null,
  chatId: string,
  hostId: string | null,
): ChatPowers {
  const chats = state.chats.byId;
  const chat =
    Object.hasOwn(chats, chatId) && chats[chatId].hostId === hostId
      ? chats[chatId]
      : null;
  if (chat === null) {
    const setAside =
      hostId !== null &&
      hostId === laneHostId &&
      (state.chatMigration.result?.setAsideChatIds.some(
        (named) => named.chatId === chatId,
      ) ??
        false);
    return setAside ? "set-aside" : "full";
  }
  return chatPowers(
    {
      chatId,
      ownerUserId: chat.userId,
      originHostId: chat.hostId,
      chatKind: chat.chatKind ?? null,
    },
    { laneHostId, result: state.chatMigration.result },
  );
}

/** {@link chatPowersIn} for a chat of the surrounding task, as it changes. */
export function useChatPowers(
  chatId: string,
  hostId: string | null,
): ChatPowers {
  const laneHostId = useEpicSessionHostId();
  return useMaybeEpicStore(
    (state) => chatPowersIn(state, laneHostId, chatId, hostId),
    "full",
  );
}

/** {@link chatPowersIn} read now, as a write is dispatched. */
export function readChatPowers(
  handle: OpenEpicStoreHandle,
  chatId: string,
  hostId: string | null,
): ChatPowers {
  return chatPowersIn(
    handle.store.getState(),
    getEpicSessionHandleHostId(handle),
    chatId,
    hostId,
  );
}

/**
 * Whether the chat a published copy shows is set aside, by the copy's own
 * identity: its owner and the host it lives on. Set aside is decided by the
 * lists alone, whatever kind the chat states, so no row of this task is read.
 */
export function usePublishedChatSetAside(ref: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
}): boolean {
  const laneHostId = useEpicSessionHostId();
  const { chatId, ownerUserId, ownerHostId } = ref;
  return useMaybeEpicStore(
    (state) =>
      chatPowers(
        { chatId, ownerUserId, originHostId: ownerHostId, chatKind: null },
        { laneHostId, result: state.chatMigration.result },
      ) === "set-aside",
    false,
  );
}
