import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

function warmChatSessionWithOwner(
  chatId: string,
  hostId: string,
  ownerUserId: string | null,
): void {
  const registry = __getChatSessionRegistryForTests();
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId,
    epicId: "task-1",
    chatId,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  if (ownerUserId !== null) {
    handle.store.setState({
      access: { role: "owner", ownerUserId, canAct: true },
    });
  }
  registry.acquire(
    { epicId: "task-1", chatId, hostId, scopeKey: "tab-swap" },
    () => handle,
  );
  registry.releaseHandle("task-1", chatId, hostId, handle);
}

/** A session left warm on `hostId`, as a closed or swapped tab leaves one. */
export function warmChatSession(chatId: string, hostId: string): void {
  warmChatSessionWithOwner(chatId, hostId, null);
}

/** A warm session whose store already proved its chat owner via `access.ownerUserId`. */
export function warmOwnedChatSession(
  chatId: string,
  hostId: string,
  ownerUserId: string,
): void {
  warmChatSessionWithOwner(chatId, hostId, ownerUserId);
}
