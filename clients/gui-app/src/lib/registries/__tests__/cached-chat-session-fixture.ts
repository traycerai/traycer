import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

interface CachedChatAddress {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

/** A real session whose stream sends nothing; `streams` takes its callbacks. */
export function createFixtureChatSession(
  address: CachedChatAddress,
  streams: ChatStreamCallbacks[],
): ChatSessionStoreHandle {
  const { epicId, chatId, hostId } = address;
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    epicId,
    chatId,
    hostId,
    userId: "user-1",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, callbacks) => {
      streams.push(callbacks);
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
}

/**
 * Caches a real session for this address in the window's registry, kept warm as
 * a tab that moved on leaves it, with its stream closed fatally as `fatalCode`
 * (`null` leaves it open).
 */
export function cacheChatSession(
  address: CachedChatAddress,
  fatalCode: string | null,
): void {
  const { epicId, chatId, hostId } = address;
  const streams: ChatStreamCallbacks[] = [];
  const registry = getChatSessionRegistry();
  registry.acquire(
    { epicId, chatId, hostId, scopeKey: "cached-session-fixture" },
    () => createFixtureChatSession(address, streams),
  );
  if (fatalCode !== null) {
    streams.at(-1)?.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: fatalCode,
          reason: fatalCode,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
  }
  registry.release(epicId, chatId, hostId);
}

export function holdsCachedChatSession(address: CachedChatAddress): boolean {
  const { epicId, chatId, hostId } = address;
  return getChatSessionRegistry().peek(epicId, chatId, hostId) !== null;
}
