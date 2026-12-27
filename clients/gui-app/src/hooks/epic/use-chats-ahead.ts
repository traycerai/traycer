import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { OpenChatRows } from "@/providers/open-chat-rows-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isFromTaskHost } from "@/stores/chats/opening-transcript";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatsAheadOf,
  type ChatRowsAhead,
} from "@/stores/epics/open-epic/chats-ahead";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";

/**
 * The open task's chats as they came with a chat that is drawn, before the
 * task's own list of them is in, or `null`. Only for what draws them. What acts
 * on a chat reads the task, which does not hold it yet.
 */
export function useChatsAhead(): OpenChatRows | null {
  return useMaybeEpicStore((state) => state.chatsAhead?.at(0) ?? null, null);
}

/**
 * `rows` as the open task's own (`areAll`: as all it has), where they are its
 * viewer's and the stream came from this task's host.
 */
export function useRowsOfOpenTask(
  rows: ChatRowsAhead | null,
  areAll: boolean,
  servingHostId: string | undefined,
): OpenChatRows | null {
  const hostId = useMaybeOpenEpicHandle()?.hostId ?? null;
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  return useMemo(
    () =>
      rows === null || !isFromTaskHost(hostId, servingHostId)
        ? null
        : chatsAheadOf(rows, areAll, viewerUserId),
    [areAll, hostId, rows, viewerUserId, servingHostId],
  );
}

/** The chats that `chat`'s stream, which opens with the task, brings ahead of its tile. */
function useRowsOfSession(chat: OpenChatAddress): OpenChatRows | null {
  const session = useExistingChatSessionHandle(
    chat.epicId,
    chat.chatId,
    chat.hostId,
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      session === null ? () => undefined : session.store.subscribe(listener),
    [session],
  );
  const rows = useSyncExternalStore(subscribe, () => {
    const brought = session?.store.getState().openingTaskChats ?? null;
    return brought === null || brought.word === "ended" ? null : brought.rows;
  });
  return useRowsOfOpenTask(rows, true, session?.servingHostId);
}

interface OpenChatAddress {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

/** Which chat is asked about: whose, by the tile that asks, and for whom. */
interface ChatAsked {
  readonly address: string;
  readonly askedOwner: string | undefined;
  readonly viewerUserId: string | null;
}

/** That a chat was named by chats that came ahead of the task's list. */
interface HeardChat extends ChatAsked {
  readonly ownerUserId: string | null;
}

/** A tile may learn whose chat it is. One that no longer says so asks anew. */
function isSameChat(heard: HeardChat, asked: ChatAsked): boolean {
  return (
    heard.address === asked.address &&
    heard.viewerUserId === asked.viewerUserId &&
    (asked.askedOwner === undefined
      ? heard.askedOwner === undefined
      : heard.ownerUserId === asked.askedOwner)
  );
}

/**
 * Whether a chat is there to be opened: `listed` by the task, or named by chats
 * that came ahead of that list, as its computer had it saved. The latter holds
 * from then on, whatever becomes of those chats, while this asks about that
 * person's chat for the same viewer. A chat that is still being made is never
 * among them, and one that its computer still converts isn't there yet.
 */
export function useChatListed(
  listed: boolean,
  chat: OpenChatAddress & { readonly ownerUserId: string | undefined },
): boolean {
  const { epicId, chatId, hostId, ownerUserId } = chat;
  const shown = useChatsAhead();
  const brought = useRowsOfSession(chat);
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const named = useMaybeEpicStore((state) => {
    for (const ahead of [shown, brought]) {
      const { byId } = ahead?.read(state).chats ?? NO_CHATS;
      if (!Object.hasOwn(byId, chatId)) continue;
      const { hostId: onHost, userId, pendingMove } = byId[chatId];
      if (!pendingMove && onHost === hostId && isOwnedBy(ownerUserId, userId))
        return userId;
    }
    return undefined;
  }, undefined);
  const asked = {
    address: sessionKeyOf([epicId, hostId, chatId]),
    askedOwner: ownerUserId,
    viewerUserId,
  };
  const [heard, setHeard] = useState<HeardChat | null>(null);
  const isHeard = heard !== null && isSameChat(heard, asked);
  if (isHeard) {
    if (heard.askedOwner !== ownerUserId) setHeard({ ...heard, ...asked });
  } else if (named !== undefined) setHeard({ ...asked, ownerUserId: named });
  else if (heard !== null) setHeard(null);
  return listed || named !== undefined || isHeard;
}

const NO_CHATS: Pick<ChatsSlice, "byId"> = { byId: {} };

function isOwnedBy(
  expected: string | undefined,
  owner: string | null,
): boolean {
  return expected === undefined || expected === owner;
}
