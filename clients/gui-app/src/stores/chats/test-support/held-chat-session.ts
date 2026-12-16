import { act } from "@testing-library/react";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/** A tool approval waiting on the person, as a chat snapshot carries it. */
export function pendingApproval(approvalId: string): ChatApprovalState {
  return {
    approvalId,
    toolName: "Bash",
    description: "Run the deploy",
    input: null,
    requestedAt: 1,
    kind: "tool",
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
  };
}

/**
 * A session of one chat held in this window's registry, as an open chat tile
 * holds it, with its snapshot landed and the given stream status and
 * approvals. Tear it down with `disposeAllChatSessions`.
 */
export function holdChatSession(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly connectionStatus: StreamConnectionStatus;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly readOnlyPool?: boolean;
}): ChatSessionStoreHandle {
  const handle = __getChatSessionRegistryForTests().acquire(
    {
      epicId: args.epicId,
      chatId: args.chatId,
      hostId: "host-a",
      scopeKey: "held-chat-session",
    },
    (epicId, chatId) => {
      const baseHandle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "host-a",
        epicId,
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
      return args.readOnlyPool === true
        ? { ...baseHandle, readOnlyPool: true as const }
        : baseHandle;
    },
  );
  act(() => {
    handle.store.setState({
      snapshotLoaded: true,
      connectionStatus: args.connectionStatus,
      pendingApprovals: [...args.pendingApprovals],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
    });
  });
  return handle;
}
