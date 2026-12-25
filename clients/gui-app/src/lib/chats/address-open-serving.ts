import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  readChatOwnerPoolState,
  type ChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import {
  readChatServingNow,
  type ChatServingFacts,
  type ChatServingForOpen,
} from "@/lib/chats/chat-serving-witness";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

export function ownerIsAway(state: ChatOwnerPoolState): boolean {
  return state === "offline" || state === "connecting";
}

/**
 * Whether the open task's list holds this chat and states no published copy
 * of it. A host states none for its own chats, so its list says nothing about
 * those.
 */
export function listedWithoutCopy(
  chat: ChatServingKey,
  ownerUserId: string,
  facts: ChatServingFacts,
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
 * The peer that answers for a chat opened by its address, as it stands now:
 * {@link readChatServingNow}, and the pool while the owner's host is away. A
 * chat the list holds without a published copy has nothing there, so none
 * serves it until its host is back.
 */
export function readAddressServingNow(input: {
  readonly chat: ChatServingKey;
  readonly ownerUserId: string;
  readonly witness: RetainingChatServingWitness | null;
  readonly readFacts: () => ChatServingFacts;
  readonly directory: HostDirectoryService | null;
}): ChatServingForOpen | null {
  const { chat, ownerUserId, witness, readFacts, directory } = input;
  const serving = readChatServingNow({ chat, witness, readFacts });
  if (!ownerIsAway(readChatOwnerPoolState(chat.hostId, directory))) {
    return serving;
  }
  if (!listedWithoutCopy(chat, ownerUserId, readFacts())) {
    return { kind: "served", hostId: POOL_HOST_ID };
  }
  return serving?.kind === "served" && serving.hostId !== POOL_HOST_ID
    ? { kind: "unserved" }
    : serving;
}
