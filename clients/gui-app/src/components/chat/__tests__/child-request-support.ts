import { act } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { vi } from "vitest";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { OWNER_ACCESS } from "@/stores/chats/__tests__/request-test-support";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

export const EPIC = "epic-kids";
export const PARENT = "chat-parent";

/** A live chat session in the registry, as an open tile holds it. */
export function holdSession(
  chatId: string,
  hostId: string,
  requests: ReadonlyArray<ChatRequest>,
): ChatSessionStoreHandle {
  return holdSessionOfTask(EPIC, chatId, hostId, requests);
}

/** {@link holdSession} for a chat of another task than {@link EPIC}. */
export function holdSessionOfTask(
  taskId: string,
  chatId: string,
  hostId: string,
  requests: ReadonlyArray<ChatRequest>,
): ChatSessionStoreHandle {
  const handle = __getChatSessionRegistryForTests().acquire(
    { epicId: taskId, chatId, hostId, scopeKey: "child-request-support" },
    (epicId, id) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId,
        epicId,
        chatId: id,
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
      }),
  );
  const decideRequest = vi.fn(handle.store.getState().decideRequest);
  act(() => {
    handle.store.setState({
      snapshotLoaded: true,
      connectionStatus: "open",
      access: { ...OWNER_ACCESS, ownerUserId: "owner" },
      requestsProtocolSupported: true,
      pendingRequests: [...requests],
      decideRequest,
    });
  });
  return handle;
}

export function setRequests(
  handle: ChatSessionStoreHandle,
  requests: ReadonlyArray<ChatRequest>,
): void {
  act(() => {
    handle.store.setState({ pendingRequests: [...requests] });
  });
}

/** An `request.opened` row naming `chatId`'s request, open unless `resolvedAt`. */
export function requestRow(input: {
  readonly chatId: string;
  readonly requestKind: "input" | "permission" | "secret";
  readonly epicId: string;
  readonly resolvedAt: number | null;
}): Extract<HostNotificationFeedEntry, { kind: "request.opened" }> {
  const id = `row-${input.chatId}-${input.requestKind}-${input.epicId}`;
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "request.opened",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: input.resolvedAt,
    epicId: input.epicId,
    chatId: input.chatId,
    payload: {
      kind: "agent_request",
      epicId: input.epicId,
      chatId: input.chatId,
      chatTitle: "Agent",
      taskTitle: "Task",
      requestId: `req-${input.chatId}`,
      requestKind: input.requestKind,
    },
  };
}

export function seedRows(rows: ReadonlyArray<HostNotificationFeedEntry>): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [...rows], nextCursor: null },
      summary: { unreadCount: rows.length, attentionCount: 0 },
    });
  });
}

/** The tree: parent, child (host-b), grandchild, a thread, and a stranger. */
export function warmTree(): void {
  warmEpic(EPIC, [
    chatProjection(PARENT, { title: "Lead", parentId: null }),
    chatProjection("child", {
      title: "Builder",
      parentId: PARENT,
      hostId: "host-b",
    }),
    chatProjection("grandchild", { title: "Tester", parentId: "child" }),
    chatProjection("thread", {
      title: "Side thread",
      parentId: PARENT,
      threadOf: PARENT,
    }),
    chatProjection("resolved", { title: "Done", parentId: PARENT }),
    chatProjection("asked-input", { title: "Asker", parentId: PARENT }),
    chatProjection("cross", { title: "Cross", parentId: PARENT }),
    chatProjection("stranger", { title: "Other", parentId: null }),
    chatProjection("stranger-agent", {
      title: "Other agent",
      parentId: "stranger",
    }),
  ]);
}

/** Two ordered workers for requests that stay mounted as the standing card changes. */
export function warmTreeWithWorkers(): void {
  warmEpic(EPIC, [
    chatProjection(PARENT, { title: "Lead", parentId: null }),
    chatProjection("worker-a", {
      title: "First worker",
      parentId: PARENT,
      hostId: "host-a",
    }),
    chatProjection("worker-b", {
      title: "Later worker",
      parentId: PARENT,
      hostId: "host-b",
    }),
  ]);
}

export function EpicSession(props: {
  readonly children: ReactNode;
}): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error(`${EPIC} is not warm`);
  return createElement(
    EpicSessionContext.Provider,
    { value: handle },
    props.children,
  );
}
