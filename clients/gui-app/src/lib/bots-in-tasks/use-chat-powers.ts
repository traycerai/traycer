import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatPowers, type ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * The powers of the task's chat `chatId`, from its row and the chat
 * migration's current result on the status lane bound to `laneHostId`. A chat
 * the task holds no row for keeps today's powers.
 */
export function chatPowersIn(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
  laneHostId: string | null,
  chatId: string,
): ChatPowers {
  const chats = state.chats.byId;
  const chat = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  return chatPowers(
    chat === null
      ? null
      : {
          chatId,
          ownerUserId: chat.userId,
          originHostId: chat.hostId,
          chatKind: chat.chatKind ?? null,
        },
    { laneHostId, result: state.chatMigration.result },
  );
}

/** {@link chatPowersIn} for a chat of the surrounding task, as it changes. */
export function useChatPowers(chatId: string): ChatPowers {
  const laneHostId = useEpicSessionHostId();
  return useMaybeEpicStore(
    (state) => chatPowersIn(state, laneHostId, chatId),
    "full",
  );
}

/** {@link chatPowersIn} read now, as a write is dispatched. */
export function readChatPowers(
  handle: OpenEpicStoreHandle,
  chatId: string,
): ChatPowers {
  return chatPowersIn(
    handle.store.getState(),
    getEpicSessionHandleHostId(handle),
    chatId,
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
