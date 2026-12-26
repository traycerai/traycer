import { use, useCallback, useSyncExternalStore } from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  EpicSessionContext,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface ChatOfHost {
  readonly chatId: string;
  readonly hostId: string | null;
  readonly userId: string | null;
}

/** What the task's records say of a chat's copy. */
export type PublishedChatRecords = Pick<
  OpenEpicState,
  "chatRecordHeads" | "evictedChatIds"
>;

/**
 * The owner a chat's tile is keyed by, with which it reads the chat's copy in
 * Traycer cloud. `null` while the task's records say neither that the chat has
 * a published head nor that its host dropped it, which a host does only with a
 * chat it has published. Only the host that lists the records says so, and only
 * of its own chats: `listHostId` is the task's session host. Always `null` in a
 * build with no pool, where no tile reads that copy.
 */
export function publishedChatOwner(
  records: PublishedChatRecords,
  listHostId: string | null,
  chat: ChatOfHost,
): string | null {
  const { chatId, hostId, userId } = chat;
  if (
    readProcessHostRpcTierPlan().pool === null ||
    hostId === null ||
    hostId === "" ||
    userId === null ||
    userId === ""
  )
    return null;
  return (listHostId === hostId && records.evictedChatIds.has(chatId)) ||
    Object.hasOwn(
      records.chatRecordHeads,
      chatRecordKey(userId, hostId, chatId),
    )
    ? userId
    : null;
}

/** {@link publishedChatOwner} from the open task, `null` outside `epicId`. */
export function usePublishedChatOwner(
  epicId: string,
  chat: ChatOfHost,
): string | null {
  const handle = use(EpicSessionContext);
  const store =
    handle !== null && handle.epicId === epicId ? handle.store : null;
  const listHostId =
    handle === null ? null : getEpicSessionHandleHostId(handle);
  const { chatId, hostId, userId } = chat;
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null ? () => undefined : store.subscribe(onChange),
    [store],
  );
  const read = (): string | null =>
    store === null
      ? null
      : publishedChatOwner(store.getState(), listHostId, {
          chatId,
          hostId,
          userId,
        });
  return useSyncExternalStore(subscribe, read, read);
}
