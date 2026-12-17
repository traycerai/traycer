import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  chatPowers,
  exemptKindOf,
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
import { useHostReportsOlderTraycer } from "@/lib/bots-in-tasks/older-computer-version";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import {
  isNewTaskBotPending,
  useNewTaskBotsVersion,
} from "@/lib/bots-in-tasks/new-task-bot";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

interface ChatPowersAddress {
  readonly chatId: string;
  readonly hostId: string | null;
  readonly ownerUserId?: string | null;
}

/**
 * The powers of the task's chat `chatId` on `hostId`, the host the caller
 * reads it on, from its row and the chat migration's current result on the
 * status lane bound to `laneHostId`.
 *
 * The task's rows hold one chat per id, so a chat with the same id on another
 * host can hold that slot; its kind and reason are not this chat's. For an
 * owner-qualified address, a hostless row belongs to the task session's host.
 *
 * A new task's first chat this window made on that host in this task
 * (`new-task-bot.ts`) has no row yet and counts as created here until its row
 * arrives.
 */
export function chatPowersIn(
  state: Pick<OpenEpicState, "epicId" | "chats" | "chatMigration">,
  chat: ChatPowersAddress,
  laneHostId: string | null,
  facts: ChatPowersFacts,
): ChatPowers {
  const { chatId, hostId } = chat;
  const row = chatRowOn(state, chat, laneHostId);
  const ownerUserId = chat.ownerUserId ?? row?.userId ?? null;
  const record =
    row === null && ownerUserId === null
      ? null
      : {
          chatId,
          ownerUserId,
          chatKind: row?.chatKind ?? null,
          threadOf: row?.threadOf ?? null,
        };
  const newTaskBot =
    row === null && isNewTaskBotPending(hostId, state.epicId, chatId);
  return chatPowers(
    { chatId, hostId, record },
    { laneHostId, result: state.chatMigration.result },
    newTaskBot ? { ...facts, createdHere: true } : facts,
  );
}

/**
 * The task's row of `chatId` as the chat on `hostId`: a row on that host, or
 * one with no host. A chat with the same id on another host is not this chat.
 */
function chatRowOn(
  state: Pick<OpenEpicState, "chats">,
  chat: ChatPowersAddress,
  laneHostId: string | null,
): ChatProjection | null {
  const { chatId, hostId, ownerUserId } = chat;
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const row = chats[chatId];
  if (row.hostId !== null && row.hostId !== hostId) return null;
  if (ownerUserId === undefined || ownerUserId === null) return row;
  if (row.userId !== ownerUserId) return null;
  return row.hostId !== null || (hostId !== null && hostId === laneHostId)
    ? row
    : null;
}

/**
 * The kind the chat states, `null` when it states none: its row's on its own
 * host, or, for a chat of the lane's host whose row states none, the kind the
 * lane's result names it exempt with (a held file stores no kind).
 */
export function statedKindOn(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
  chat: ChatPowersAddress,
  laneHostId: string | null,
): ChatKind | null {
  const { chatId, hostId } = chat;
  const row = chatRowOn(state, chat, laneHostId);
  const kind = row?.chatKind ?? null;
  if (kind !== null || hostId === null || hostId !== laneHostId) return kind;
  return exemptKindOf(
    state.chatMigration.result,
    chatId,
    chat.ownerUserId ?? row?.userId ?? null,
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

/**
 * {@link chatPowersIn} for a chat of the surrounding task, as it changes. With
 * no task open nothing says the chat is open, so it is `unknown`, unless this
 * window made it.
 */
export function useChatPowers(
  chatId: string,
  hostId: string | null,
): ChatPowers {
  return useChatPowersForAddress({ chatId, hostId });
}

export function useChatPowersForAddress(chat: ChatPowersAddress): ChatPowers {
  const { chatId, hostId } = chat;
  const laneHostId = useEpicSessionHostId();
  const createdHere = useChatCreatedHere(chatId);
  useNewTaskBotsVersion();
  const hostRunsOlder = useHostRunsOlderTraycer(hostId ?? "");
  const laneHostRunsOlder = useHostRunsOlderTraycer(laneHostId ?? "");
  const facts: ChatPowersFacts = {
    createdHere,
    hostRunsOlder: hostId !== null && hostRunsOlder,
    laneHostRunsOlder: laneHostId !== null && laneHostRunsOlder,
  };
  return useMaybeEpicStore(
    (state) => chatPowersIn(state, chat, laneHostId, facts),
    chatPowersWithNoTask(chatId, hostId, facts),
  );
}

/**
 * {@link useChatPowers} as a list row says it: a chat nothing says is open,
 * on a computer other than the task's own that the host directory says runs
 * an older Traycer, is `older`, as its open chat's notice says from the same
 * directory (`chat-tile-lower-surfaces.tsx`), though this app has not reached
 * that computer in this run.
 */
export function useChatRowPowers(
  chatId: string,
  hostId: string | null,
): ChatPowers {
  const powers = useChatPowers(chatId, hostId);
  const laneHostId = useEpicSessionHostId();
  const reportsOlder = useHostReportsOlderTraycer(hostId);
  return powers === "unknown" &&
    hostId !== null &&
    hostId !== laneHostId &&
    reportsOlder
    ? "older"
    : powers;
}

/** {@link chatPowersIn} with no task open: no row, no lane, no result. */
export function chatPowersWithNoTask(
  chatId: string,
  hostId: string | null,
  facts: ChatPowersFacts,
): ChatPowers {
  return chatPowers(
    { chatId, hostId, record: null },
    { laneHostId: null, result: null },
    facts,
  );
}

/** {@link chatPowersIn} read now, as a write is dispatched. */
export function readChatPowers(
  handle: OpenEpicStoreHandle,
  chatId: string,
  hostId: string | null,
): ChatPowers {
  return readChatPowersForAddress(handle, { chatId, hostId });
}

export function readChatPowersForAddress(
  handle: OpenEpicStoreHandle,
  chat: ChatPowersAddress,
): ChatPowers {
  const { chatId, hostId } = chat;
  const laneHostId = getEpicSessionHandleHostId(handle);
  return chatPowersIn(
    handle.store.getState(),
    chat,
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
