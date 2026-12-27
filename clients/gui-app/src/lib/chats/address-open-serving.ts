import { useCallback, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  opensOnCopy,
  readChatPeerState,
  useChatPeer,
} from "@/lib/chats/chat-peer-state";
import type { DroppedChatFacts } from "@/lib/chats/chat-serving-witness";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

type AddressOpenFacts = Omit<DroppedChatFacts, "chatHost">;

/**
 * Whether the open task's list holds this chat and states no published copy
 * of it. A host states none for its own chats, so its list says nothing about
 * those.
 */
function listedWithoutCopy(
  chat: ChatServingKey,
  ownerUserId: string,
  facts: Pick<AddressOpenFacts, "listedStore" | "listHostId">,
): boolean {
  if (facts.listedStore === null || facts.listHostId === chat.hostId) {
    return false;
  }
  const { chatRecordRefs, chatRecordHeads } = facts.listedStore.getState();
  const key = chatRecordKey(ownerUserId, chat.hostId, chat.chatId);
  return (
    Object.hasOwn(chatRecordRefs.byKey, key) &&
    !Object.hasOwn(chatRecordHeads, key)
  );
}

/**
 * The host that answers for a chat opened by its address, as it stands now:
 * the chat's own, or the pool where a tile reads the chat's copy. `null` for a
 * chat the list holds without a copy: nothing answers for it until its host is
 * back.
 */
export function readAddressServingHost(input: {
  readonly chat: ChatServingKey;
  readonly ownerUserId: string;
  readonly facts: AddressOpenFacts;
  readonly directory: HostDirectoryService | null;
}): string | null {
  const { chat, ownerUserId, facts, directory } = input;
  if (!opensOnCopy(readChatPeerState(chat, directory, facts))) {
    return chat.hostId;
  }
  return listedWithoutCopy(chat, ownerUserId, facts) ? null : POOL_HOST_ID;
}

/** {@link readAddressServingHost}, re-read on every change. */
export function useAddressServingHost(input: {
  readonly chat: ChatServingKey;
  readonly ownerUserId: string | null;
  readonly listedStore: OpenEpicStoreHandle["store"];
  readonly listHostId: string | null;
}): string | null {
  const { chat, ownerUserId, listedStore, listHostId } = input;
  const { state } = useChatPeer(chat, null);
  const withoutCopy = useSyncExternalStore(
    listedStore.subscribe,
    useCallback(
      () =>
        ownerUserId !== null &&
        listedWithoutCopy(chat, ownerUserId, { listedStore, listHostId }),
      [chat, ownerUserId, listedStore, listHostId],
    ),
  );
  if (!opensOnCopy(state)) return chat.hostId;
  return withoutCopy ? null : POOL_HOST_ID;
}
