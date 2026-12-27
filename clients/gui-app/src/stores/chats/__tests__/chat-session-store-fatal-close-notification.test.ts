/**
 * An adjudicated fatal close of a chat stream raises the app's "Agent stream
 * closed unexpectedly" notification, unless the session's opener said its
 * surface tells the failure itself (`fatalCloseNotification: "silent"`, a
 * bot's channel and threads). Driven through the stream callbacks a host
 * would call, into a real app-local notifications store.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  beginChatLiveMove,
  clearChatLiveMoveForOperation,
  completeChatLiveMoveRequest,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { queryClient } from "@/lib/query-client";
import { createLiveChatCompletionAcknowledgementTransport } from "@/lib/notifications/live-chat-completion-acknowledgements";
import {
  createChatSessionStoreWithNotificationDependencies,
  type ChatSessionStoreOptions,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { createAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  forgetEndedSandboxHost,
  recordEndedSandboxHost,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";

const failureId = (hostId: string, code: string): string =>
  `stream.transport.error:${hostId}:chat-1:${code}`;

const disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  forgetEndedSandboxHost("host-1");
  // The notifications store persists under its name; the next case starts bare.
  window.localStorage.clear();
});

function buildSession(
  hostId: string,
  notificationOption: Pick<
    ChatSessionStoreOptions,
    "fatalCloseNotification" | "openedByAddress"
  >,
): {
  readonly callbacks: () => ChatStreamCallbacks;
  readonly failureIds: () => ReadonlyArray<string>;
} {
  const transport = createLiveChatCompletionAcknowledgementTransport(
    "fatal-close-notification",
  );
  const notifications = createAppLocalNotificationsStore(
    "fatal-close-notification-store",
  );
  notifications.getState().activateIdentity("user-1");
  const callbackHistory: ChatStreamCallbacks[] = [];
  const handle = createChatSessionStoreWithNotificationDependencies(
    {
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId,
      epicId: "epic-1",
      chatId: "chat-1",
      userId: "user-1",
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: (_epicId, _chatId, callbacks) => {
        callbackHistory.push(callbacks);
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
      ...notificationOption,
    },
    {
      completionAcknowledgements: transport,
      appLocalNotifications: notifications,
    },
  );
  disposers.push(() => {
    handle.store.getState().dispose();
    transport.dispose();
  });
  return {
    callbacks: () => {
      const callbacks = callbackHistory.at(-1);
      if (callbacks === undefined) throw new Error("Expected chat callbacks");
      return callbacks;
    },
    failureIds: () => Object.keys(notifications.getState().byId),
  };
}

function closeFatally(callbacks: ChatStreamCallbacks, code: string): void {
  callbacks.onConnectionStatus(
    "closed",
    {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code,
        reason:
          code === "CONNECTION_LOST" ? "Connection lost" : `${code}: stated`,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    },
    null,
    null,
  );
}

describe("a chat session's fatal close notification", () => {
  it("raises the stream failure notification when the option is absent", () => {
    const session = buildSession("host-1", {});

    closeFatally(session.callbacks(), "CONNECTION_LOST");

    expect(session.failureIds()).toEqual([
      failureId("host-1", "CONNECTION_LOST"),
    ]);
  });

  it("raises none for a session whose surface says the failure itself", () => {
    const session = buildSession("host-1", {
      fatalCloseNotification: "silent",
    });

    closeFatally(session.callbacks(), "CONNECTION_LOST");

    expect(session.failureIds()).toEqual([]);
  });

  it("raises none for a host a member destroyed, whose session ends as a revocation", () => {
    recordEndedSandboxHost("host-1", {
      name: "e2e-sbx-win2",
      at: 1_000,
      actor: { userId: "user-1", displayName: null },
    });
    const session = buildSession("host-1", {});

    closeFatally(session.callbacks(), "CONNECTION_LOST");

    expect(session.failureIds()).toEqual([]);
  });

  it("still raises for a host that was not destroyed", () => {
    recordEndedSandboxHost("host-1", {
      name: "e2e-sbx-win2",
      at: 1_000,
      actor: { userId: "user-1", displayName: null },
    });
    const session = buildSession("host-2", {});

    closeFatally(session.callbacks(), "CONNECTION_LOST");

    expect(session.failureIds()).toEqual([
      failureId("host-2", "CONNECTION_LOST"),
    ]);
  });

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "raises none for the serving host's refusal of an open by address, %s",
    (code) => {
      const session = buildSession("host-1", { openedByAddress: true });

      closeFatally(session.callbacks(), code);

      expect(session.failureIds()).toEqual([]);
    },
  );

  it("still raises for another non-retryable code", () => {
    const session = buildSession("host-1", {});

    closeFatally(session.callbacks(), "INCOMPATIBLE");

    expect(session.failureIds()).toEqual([failureId("host-1", "INCOMPATIBLE")]);
  });

  it("raises none for a chat its own host set aside, whose card says so with Report", () => {
    const session = buildSession("host-1", {});

    closeFatally(session.callbacks(), "CHAT_SET_ASIDE");

    expect(session.failureIds()).toEqual([]);
  });

  it("still raises for another non-retryable close from the same host", () => {
    const session = buildSession("host-1", {});

    closeFatally(session.callbacks(), "CHAT_STORE_UNUSABLE");

    expect(session.failureIds()).toEqual([
      `stream.transport.error:host-1:chat-1:CHAT_STORE_UNUSABLE`,
    ]);
  });
});

describe("a moved chat's old host closing it CHAT_NOT_VISIBLE", () => {
  const move = {
    epicId: "epic-1",
    chatId: "chat-1",
    sourceHostId: "host-1",
    targetLabel: null,
  };

  function beginMove(): void {
    beginChatLiveMove({
      ...move,
      operationId: "move-1",
      targetHostId: "host-2",
      ownerUserId: "user-1",
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    });
  }

  function settleMove(): void {
    beginMove();
    completeChatLiveMoveRequest({
      ...move,
      ownerUserId: "user-1",
      sourceTransfer: 0,
      ownerHostId: "host-2",
    });
    clearChatLiveMoveForOperation(move.epicId, move.chatId, "move-1");
  }

  function cloudListNamesNewHost(): void {
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: "host-1",
        viewerUserId: "user-1",
        taskId: move.epicId,
      }),
      {
        chats: [
          cloudRowOwnedBy({
            taskId: move.epicId,
            chatId: move.chatId,
            ownerUserId: "user-1",
            isOwnedByViewer: true,
            ownerHostId: "host-2",
          }),
        ],
      },
    );
  }

  afterEach(() => {
    resetChatLiveMovesForTests();
    queryClient.clear();
  });

  it.each([
    { when: "its move is in flight", arrange: beginMove },
    { when: "its move has settled", arrange: settleMove },
    {
      when: "the cloud list names another host",
      arrange: cloudListNamesNewHost,
    },
  ])("raises nothing when $when", ({ arrange }) => {
    arrange();
    const session = buildSession("host-1", {});

    closeFatally(session.callbacks(), "CHAT_NOT_VISIBLE");

    expect(session.failureIds()).toEqual([]);
  });

  it.each([
    {
      close: "CHAT_NOT_VISIBLE for a chat that has not moved",
      arrange: () => undefined,
      hostId: "host-1",
      code: "CHAT_NOT_VISIBLE",
    },
    {
      close: "CHAT_NOT_VISIBLE from the move's destination",
      arrange: beginMove,
      hostId: "host-2",
      code: "CHAT_NOT_VISIBLE",
    },
    {
      close: "another fatal close from the host being left",
      arrange: beginMove,
      hostId: "host-1",
      code: "CONNECTION_LOST",
    },
  ])("still raises $close", ({ arrange, hostId, code }) => {
    arrange();
    const session = buildSession(hostId, {});

    closeFatally(session.callbacks(), code);

    expect(session.failureIds()).toEqual([failureId(hostId, code)]);
  });
});
