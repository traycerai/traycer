import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  chatPowers,
  type ChatPowers,
  type ChatPowersFacts,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  chatCreatedHere,
  useChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  hostRunsOlderTraycer,
  useHostRunsOlderTraycer,
} from "@/lib/bots-in-tasks/older-computer";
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
 * host can hold that slot; its kind and reason are not this chat's. A row with
 * no host (a legacy one, or one carried while the session re-points) is read
 * as this chat's.
 */
export function chatPowersIn(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
  chat: { readonly chatId: string; readonly hostId: string | null },
  laneHostId: string | null,
  facts: ChatPowersFacts,
): ChatPowers {
  const { chatId, hostId } = chat;
  const chats = state.chats.byId;
  const row = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  const record =
    row !== null && (row.hostId === hostId || row.hostId === null)
      ? {
          chatId,
          ownerUserId: row.userId,
          chatKind: row.chatKind ?? null,
          threadOf: row.threadOf ?? null,
        }
      : null;
  return chatPowers(
    { chatId, hostId, record },
    { laneHostId, result: state.chatMigration.result },
    facts,
  );
}

/** The facts {@link chatPowersIn} takes, read now. */
export function readChatPowersFacts(
  chatId: string,
  hostId: string | null,
  laneHostId: string | null,
): ChatPowersFacts {
  return {
    createdHere: chatCreatedHere(chatId),
    hostRunsOlder: hostId !== null && hostRunsOlderTraycer(hostId),
    laneHostRunsOlder: laneHostId !== null && hostRunsOlderTraycer(laneHostId),
  };
}

/** {@link chatPowersIn} for a chat of the surrounding task, as it changes. */
export function useChatPowers(
  chatId: string,
  hostId: string | null,
): ChatPowers {
  const laneHostId = useEpicSessionHostId();
  const createdHere = useChatCreatedHere(chatId);
  const hostRunsOlder = useHostRunsOlderTraycer(hostId ?? "");
  const laneHostRunsOlder = useHostRunsOlderTraycer(laneHostId ?? "");
  return useMaybeEpicStore(
    (state) =>
      chatPowersIn(state, { chatId, hostId }, laneHostId, {
        createdHere,
        hostRunsOlder: hostId !== null && hostRunsOlder,
        laneHostRunsOlder: laneHostId !== null && laneHostRunsOlder,
      }),
    "full",
  );
}

/** {@link chatPowersIn} read now, as a write is dispatched. */
export function readChatPowers(
  handle: OpenEpicStoreHandle,
  chatId: string,
  hostId: string | null,
): ChatPowers {
  const laneHostId = getEpicSessionHandleHostId(handle);
  return chatPowersIn(
    handle.store.getState(),
    { chatId, hostId },
    laneHostId,
    readChatPowersFacts(chatId, hostId, laneHostId),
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
        {
          chatId,
          hostId: ownerHostId,
          record: { chatId, ownerUserId, chatKind: null, threadOf: null },
        },
        { laneHostId, result: state.chatMigration.result },
        { createdHere: false, hostRunsOlder: false, laneHostRunsOlder: false },
      ) === "set-aside",
    false,
  );
}
