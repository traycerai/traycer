import { act } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { vi } from "vitest";
import type {
  ChatApprovalState,
  ChatFileEditApprovalState,
  ChatRequest,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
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
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  chatProjection,
  warmEpic,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

export const EPIC = "epic-kids";
export const PARENT = "chat-parent";

type DecisionFrame = Extract<
  ChatSubscribeClientFrame,
  {
    readonly kind:
      | "requestAnswer"
      | "requestDecide"
      | "approvalDecision"
      | "fileEditApprovalDecision";
  }
>;

interface HeldSessionActions {
  callbacks: ChatStreamCallbacks | null;
  lastAction: DecisionFrame | null;
}

const actionsByHandle = new WeakMap<
  ChatSessionStoreHandle,
  HeldSessionActions
>();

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
  const actions: HeldSessionActions = { callbacks: null, lastAction: null };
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
        streamClientFactory: (_task, _chat, callbacks) => {
          actions.callbacks = callbacks;
          return {
            sendAction: (frame) => {
              if (
                frame.kind === "requestAnswer" ||
                frame.kind === "requestDecide" ||
                frame.kind === "approvalDecision" ||
                frame.kind === "fileEditApprovalDecision"
              )
                actions.lastAction = frame;
            },
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          };
        },
      }),
  );
  actionsByHandle.set(handle, actions);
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

export function acceptLastAction(handle: ChatSessionStoreHandle): void {
  const actions = actionsByHandle.get(handle);
  const action = actions?.lastAction;
  const callbacks = actions?.callbacks;
  if (
    action === null ||
    action === undefined ||
    callbacks === null ||
    callbacks === undefined
  )
    throw new Error("session has no action to accept");
  act(() => {
    callbacks.onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: action.epicId,
      chatId: action.chatId,
      clientActionId: action.clientActionId,
      action: action.kind,
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });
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

/** An unresolved `approval.requested` row naming `chatId`'s waiting turn. */
export function approvalRow(
  chatId: string,
): Extract<HostNotificationFeedEntry, { kind: "approval.requested" }> {
  const id = `row-${chatId}-approval`;
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC,
    chatId,
    payload: {
      kind: "approval",
      epicId: EPIC,
      chatId,
      chatTitle: "Agent",
      taskTitle: "Task",
      approvalId: `approval-${chatId}`,
    },
  };
}

/** A command the turn waits on the person for. */
export function waitingCommand(
  approvalId: string,
  extra: Partial<ChatApprovalState>,
): ChatApprovalState {
  return {
    approvalId,
    toolName: "bash",
    description: "Run the tests",
    input: { command: "bun run test" },
    requestedAt: 1,
    kind: "tool",
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
    ...extra,
  };
}

/** An edit the turn waits on the person for. */
export function waitingEdit(
  approvalId: string,
  paths: ReadonlyArray<string>,
): ChatFileEditApprovalState {
  return {
    approvalId,
    toolName: "Edit",
    description: "Edit files",
    paths: [...paths],
    operation: "edit",
    input: null,
    requestedAt: 1,
  };
}

/** The approvals `handle`'s turn waits on, and spies for the decisions. */
export function setApprovals(
  handle: ChatSessionStoreHandle,
  approvals: ReadonlyArray<ChatApprovalState>,
  fileEdits: ReadonlyArray<ChatFileEditApprovalState>,
): void {
  act(() => {
    handle.store.setState({
      subscriberMayAct: true,
      pendingApprovals: [...approvals],
      pendingFileEditApprovals: [...fileEdits],
      approvalDecision: vi.fn(() => null),
      fileEditApprovalDecision: vi.fn(() => null),
    });
  });
}

/** Updates what a child waits on without replacing its real decision actions. */
export function setApprovalsWithRealActions(
  handle: ChatSessionStoreHandle,
  approvals: ReadonlyArray<ChatApprovalState>,
  fileEdits: ReadonlyArray<ChatFileEditApprovalState>,
): void {
  act(() => {
    handle.store.setState({
      subscriberMayAct: true,
      pendingApprovals: [...approvals],
      pendingFileEditApprovals: [...fileEdits],
    });
  });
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

/** {@link EPIC} holding `chats`, its session served by `hostId`. */
export function warmTaskServedBy(
  hostId: string,
  chats: ReadonlyArray<ChatProjection>,
): void {
  warmEpicAtHost(EPIC, chats, hostId);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error(`${EPIC} is not warm`);
  handleHostIds.set(handle, hostId);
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
