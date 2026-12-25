import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { redialRemoteSessionsFor } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { ChatLocateRowResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { TranscriptRowLocator } from "@traycer/protocol/persistence/chat-transcript/locate-row";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { openOwnedDurableStreamClient } from "@/lib/host/owned-durable-stream-client";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type ChatStreamClientFactory,
  type ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import {
  BROWSER_STREAM_FLUSH_TIMERS,
  createStreamFlushCoordinator,
} from "@/stores/chats/stream-flush-coordinator";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { ensureProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  MOBILE_RETENTION_PROFILE,
  setRetentionProfile,
} from "@/stores/replica-memory/retention-profile";

/** What a chat needs from whoever serves it. */
export interface ChatLine {
  /** The chat's own computer. */
  readonly hostId: string;
  /** Who answers: that computer, or Traycer cloud with its stored copy. */
  readonly servingHostId: string;
  readonly userId: string | null;
  /** Names the computer's identity. A chat opened under another starts afresh. */
  readonly scopeKey: string;
  /** A connection of the chat's own, so a kept chat outlives its screen. */
  openStream(): DurableStreamTransport;
  /** The computer refused this sign-in. */
  onAuthError(): void;
  locateRow(
    epicId: string,
    chatId: string,
    target: TranscriptRowLocator,
  ): Promise<ChatLocateRowResponse>;
}

const wakeReason = "user-retry";
const environment = createRendererRuntimeEnvironment();

setRetentionProfile(MOBILE_RETENTION_PROFILE);

// The reference's own registry, so the shared code that walks it finds the
// phone's chats. A chat opened twice shares a subscription, a closed one stays
// warm for a while, and all of them are drawn from the same animation frame.
const registry = getChatSessionRegistry();
const flushes = createStreamFlushCoordinator(BROWSER_STREAM_FLUSH_TIMERS);
ensureProcessMemoryRuntime(environment);

function openStreamClient(
  line: ChatLine,
  epicId: string,
  chatId: string,
  callbacks: ChatStreamCallbacks,
  onStream: (stream: IHostStreamClient<HostStreamRpcRegistry>) => void,
): ChatStreamClientHandle {
  const { client, close } = openOwnedDurableStreamClient(
    () => line.openStream(),
    line.servingHostId,
    (wsStreamClient) => {
      onStream(wsStreamClient);
      return new ChatStreamClient({
        wsStreamClient,
        epicId,
        chatId,
        expected: null,
        expectationChecked: false,
        onExpectationChecked: () => undefined,
        callbacks,
      });
    },
  );
  return {
    sendAction: (frame) => client.sendAction(frame),
    close,
    heldRecordsLine: () => client.heldRecordsLine(),
    requestTranscriptRange: (request) => client.requestTranscriptRange(request),
    requestResnapshot: () => client.requestResnapshot(),
    sameTurnSteeringProtocolSupported: () =>
      client.sameTurnSteeringProtocolSupported(),
    draftBlobBridgeSupported: () => client.draftBlobBridgeSupported(),
    interviewSettlementActionsProtocolSupported: () =>
      client.interviewSettlementActionsProtocolSupported(),
    autoPermissionModeProtocolSupported: () =>
      client.autoPermissionModeProtocolSupported(),
    ultracodeProtocolSupported: () => client.ultracodeProtocolSupported(),
    deferredTriggerProtocolSupported: () =>
      client.deferredTriggerProtocolSupported(),
    requestsProtocolSupported: () => client.requestsProtocolSupported(),
    secretSavedProtocolSupported: () => client.secretSavedProtocolSupported(),
    queuePauseReasonProtocolSupported: () =>
      client.queuePauseReasonProtocolSupported(),
    managedCommandsOpenOnlyProtocolSupported: () =>
      client.managedCommandsOpenOnlyProtocolSupported(),
    historyFactProtocolSupported: () => client.historyFactProtocolSupported(),
    queuedSteerRestartConfirmationSupported: () =>
      client.queuedSteerRestartConfirmationSupported(),
    steerWithOtherSettingsEndsTurn: () =>
      client.steerWithOtherSettingsEndsTurn(),
    queuedWorktreeIntentProtocolSupported: () =>
      client.queuedWorktreeIntentProtocolSupported(),
    accessPublicationProtocolSupported: () =>
      client.accessPublicationProtocolSupported(),
  };
}

function createSession(
  line: ChatLine,
  epicId: string,
  chatId: string,
): ChatSessionStoreHandle {
  // `retry()` builds another connection, so a wake reads the current one.
  let current: IHostStreamClient<HostStreamRpcRegistry> | null = null;
  const connect: ChatStreamClientFactory = (epic, chat, callbacks) =>
    openStreamClient(line, epic, chat, callbacks, (stream) => {
      current = stream;
    });
  return createChatSessionStore({
    hostId: line.hostId,
    servingHostId: line.servingHostId,
    epicId,
    chatId,
    userId: line.userId,
    environment,
    streamClientFactory: connect,
    streamFlushCoordinator: flushes,
    onAuthError: () => line.onAuthError(),
    // The computer already knows its agent is signed out. Its list of
    // providers is read again to say so.
    onProviderAuthError: () =>
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(line.hostId, "providers.list"),
      }),
    wakeTransport: () =>
      current?.reconnectAll(wakeReason, { probeFirst: false, wakeProbe: null }),
    transportSilentFor: (ms) => current?.isSilentFor?.(ms) ?? false,
    redialTransportHost: () =>
      redialRemoteSessionsFor(line.servingHostId, wakeReason),
    // The chat's own screen says why it closed.
    fatalCloseNotification: "silent",
    ...(line.servingHostId === POOL_HOST_ID
      ? { poolRead: { expectedOwnerUserId: null } }
      : {}),
  });
}

export interface ChatLease {
  readonly handle: ChatSessionStoreHandle;
  release(): void;
}

export function leaseChat(
  line: ChatLine,
  epicId: string,
  chatId: string,
): ChatLease {
  const handle = registry.acquire(
    { epicId, chatId, hostId: line.hostId, scopeKey: line.scopeKey },
    (epic, chat) => createSession(line, epic, chat),
  );
  let held = true;
  return {
    handle,
    release() {
      if (!held) return;
      held = false;
      registry.releaseHandle(epicId, chatId, line.hostId, handle);
    },
  };
}

/** Ends every chat, open or warm. Nothing of an account survives its sign-out. */
export function endChats(): void {
  disposeAllChatSessions();
}

/** Open and warm chats, for the memory tests. */
export function heldChatCount(): number {
  return registry.size();
}
