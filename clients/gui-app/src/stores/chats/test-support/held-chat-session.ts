import { act } from "@testing-library/react";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  ChatAccessVerdict,
  ChatApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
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
  readonly hostId?: string;
  readonly connectionStatus: StreamConnectionStatus;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly accessVerdict?: ChatAccessVerdict;
}): ChatSessionStoreHandle {
  const hostId = args.hostId ?? "host-a";
  const handle = __getChatSessionRegistryForTests().acquire(
    {
      epicId: args.epicId,
      chatId: args.chatId,
      hostId,
      scopeKey: "held-chat-session",
    },
    (epicId, chatId) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId,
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
          accessPublicationProtocolSupported: () => true,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      }),
  );
  act(() => {
    const connectionEpoch = handle.store.getState().connectionEpoch;
    handle.store.setState({
      snapshotLoaded: true,
      connectionStatus: args.connectionStatus,
      pendingApprovals: [...args.pendingApprovals],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      ...(args.accessVerdict === undefined
        ? {}
        : {
            chatRole: { kind: "bot" as const },
            accessVerdict: args.accessVerdict,
            publication: { kind: "published" as const },
            accessVerdictEpoch: connectionEpoch,
          }),
    });
  });
  return handle;
}
