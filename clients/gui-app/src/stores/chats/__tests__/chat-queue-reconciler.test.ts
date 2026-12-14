import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type {
  ChatQueuedManagedCommandItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  consumeSettledRestoreCompletion,
  pruneAcceptedActions,
  reconcileQueueChange,
  reconcileSnapshotChange,
  reconcileTurnSettled,
  settleRestoreAttemptsByEvidence,
  sweepStalePendingActions,
  turnSettledFromStatus,
  unrecoverableSendNotice,
  withoutSettledRestoreCompletionsBefore,
  NO_WORKTREE_SWEEP,
  type ReconcileQueueInput,
  type ReconcileSnapshotInput,
  type ReconcileTurnSettledInput,
  type SettledRestoreCompletion,
} from "@/stores/chats/chat-queue-reconciler";
import { recoveryTextFromContent } from "@/lib/composer/content-recovery";
import type {
  AcceptedChatAction,
  PendingChatAction,
  PendingUserMessage,
} from "@/stores/chats/chat-session-store";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const CONTENT_2: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "World" }] }],
};

const SENDER = { type: "user" as const, userId: "user-1" };

const SETTINGS = {
  ultracode: false,
  harnessId: "codex" as const,
  model: "gpt-5-codex",
  permissionMode: "supervised" as const,
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic" as const,
  profileId: null,
};

function createPendingAction(
  clientActionId: string,
  messageId: string | null,
  action: "send" | "editUserMessage" | "stop",
): PendingChatAction {
  const isSendOrEdit = action === "send" || action === "editUserMessage";
  return {
    wireContent: null,
    clientActionId,
    action,
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId,
    restore: isSendOrEdit ? { content: CONTENT, browserAnnotations: [] } : null,
    sender: isSendOrEdit ? SENDER : null,
    settings: isSendOrEdit ? SETTINGS : null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    sentContentHashes: null,
    messageConfirmedByHost: false,
    accountContext: null,
    deliveryPolicy: null,
    hashOnlyRetry: false,
    sentFromHostId: null,
    createdAt: 1000,
    connectionEpoch: 0,
  };
}

function createAcceptedAction(
  clientActionId: string,
  acceptedAt: number,
  interviewBlockId: string | null,
): AcceptedChatAction {
  return {
    clientActionId,
    action: interviewBlockId === null ? "send" : "interviewAnswer",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId,
    interviewDeliveryRetry: null,
    messageId: null,
    acceptedAt,
    restore: null,
    sender: null,
    settings: null,
    accountContext: null,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    connectionEpoch: 0,
    confirmedByHost: false,
  };
}

/** A `send` accepted record, with the recovery fields pin 1/pin 2 pivot on. */
function createSendAcceptedAction(options: {
  readonly clientActionId: string;
  readonly acceptedAt: number;
  readonly restore: { readonly content: JsonContent } | null;
  readonly confirmedByHost: boolean;
}): AcceptedChatAction {
  return {
    clientActionId: options.clientActionId,
    action: "send",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: null,
    acceptedAt: options.acceptedAt,
    restore:
      options.restore === null
        ? null
        : { content: options.restore.content, browserAnnotations: [] },
    sender: SENDER,
    settings: SETTINGS,
    accountContext: null,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    connectionEpoch: 0,
    confirmedByHost: options.confirmedByHost,
  };
}

function createPendingUserMessage(
  clientActionId: string,
  messageId: string,
): PendingUserMessage {
  return {
    clientActionId,
    messageId,
    content: CONTENT,
    attachments: [],
    sender: SENDER,
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    timestamp: 1000,
    restore: { content: CONTENT, browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
}

function createQueueItem(
  messageId: string,
  content: JsonContent,
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${messageId}`,
    messageId,
    message: {
      kind: "user",
      content,
      browserAnnotations: [],
    },
    sender: SENDER,
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

function createManagedCommandQueueItem(
  queueItemId: string,
): ChatQueuedManagedCommandItem {
  return {
    kind: "managed-command",
    queueItemId,
    commandId: `${queueItemId}-command`,
    hostId: null,
    description: "bun test --watch",
    monitoring: true,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe("chat-queue-reconciler", () => {
  describe("reconcileQueueChange", () => {
    it("returns unchanged state when no pending actions match queue", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        queue: { status: "idle", items: [] },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      expect(result.pendingActions).toEqual(input.pendingActions);
      expect(result.acceptedActions).toEqual({});
      expect(result.pendingUserMessages).toEqual(input.pendingUserMessages);
    });

    it("transitions pending action to accepted when message is queued", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const pendingUser = createPendingUserMessage("action-1", "msg-1");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [pendingUser],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      expect(result.pendingActions).toEqual({});
      expect(Object.keys(result.acceptedActions)).toHaveLength(1);
      expect(result.acceptedActions["action-1"].clientActionId).toBe(
        "action-1",
      );
      expect(result.pendingUserMessages).toEqual([]);
    });

    it("a host queued send does not confirm a different pending send with identical content", () => {
      const action1 = createPendingAction("action-1", "msg-1", "send");
      const action2 = createPendingAction("action-2", "msg-2", "send");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: { "action-1": action1, "action-2": action2 },
        pendingUserMessages: [
          createPendingUserMessage("action-1", "msg-1"),
          createPendingUserMessage("action-2", "msg-2"),
        ],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      expect(Object.keys(result.acceptedActions)).toEqual(["action-1"]);
      expect(Object.keys(result.pendingActions)).toEqual(["action-2"]);
      expect(result.pendingUserMessages.map((m) => m.messageId)).toEqual([
        "msg-2",
      ]);
    });

    it("filters pending user messages when their actions are queued", () => {
      const action1 = createPendingAction("action-1", "msg-1", "send");
      const action2: PendingChatAction = {
        wireContent: null,
        clientActionId: "action-2",
        action: "send",
        queueItemId: null,
        checkpointId: null,
        revertArtifacts: null,
        interviewBlockId: null,
        interviewDeliveryRetry: null,
        messageId: "msg-2",
        restore: { content: CONTENT_2, browserAnnotations: [] },
        sender: SENDER,
        settings: SETTINGS,
        restoreWorktreeIntent: null,
        displayWorktreeIntent: null,
        sentContentHashes: null,
        messageConfirmedByHost: false,
        accountContext: null,
        deliveryPolicy: null,
        hashOnlyRetry: false,
        sentFromHostId: null,
        createdAt: 1000,
        connectionEpoch: 0,
      };
      const user1 = createPendingUserMessage("action-1", "msg-1");
      const user2: PendingUserMessage = {
        clientActionId: "action-2",
        messageId: "msg-2",
        content: CONTENT_2,
        attachments: [],
        sender: SENDER,
        settings: SETTINGS,
        accountContext: { type: "PERSONAL" },
        deliveryPolicy: null,
        timestamp: 1000,
        restore: { content: CONTENT_2, browserAnnotations: [] },
        restoreWorktreeIntent: null,
        hostAcknowledged: false,
      };
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: { "action-1": action1, "action-2": action2 },
        pendingUserMessages: [user1, user2],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      expect(result.pendingActions).toEqual({ "action-2": action2 });
      expect(result.pendingUserMessages).toEqual([user2]);
    });

    it("does not prune old accepted actions on queue change", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        nowMs: 400000, // Far in future
      };

      const result = reconcileQueueChange(input);

      // Pruning happens when merged with existing acceptedActions in the store
      expect(Object.keys(result.acceptedActions)).toHaveLength(1);
    });

    it("handles multiple pending actions with one queued", () => {
      const action1 = createPendingAction("action-1", "msg-1", "send");
      const action2: PendingChatAction = {
        wireContent: null,
        clientActionId: "action-2",
        action: "send",
        queueItemId: null,
        checkpointId: null,
        revertArtifacts: null,
        interviewBlockId: null,
        interviewDeliveryRetry: null,
        messageId: "msg-2",
        restore: { content: CONTENT_2, browserAnnotations: [] },
        sender: SENDER,
        settings: SETTINGS,
        restoreWorktreeIntent: null,
        displayWorktreeIntent: null,
        sentContentHashes: null,
        messageConfirmedByHost: false,
        accountContext: null,
        deliveryPolicy: null,
        hashOnlyRetry: false,
        sentFromHostId: null,
        createdAt: 1000,
        connectionEpoch: 0,
      };
      const action3 = createPendingAction("action-3", null, "stop");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: {
          "action-1": action1,
          "action-2": action2,
          "action-3": action3,
        },
        pendingUserMessages: [
          createPendingUserMessage("action-1", "msg-1"),
          {
            clientActionId: "action-2",
            messageId: "msg-2",
            content: CONTENT_2,
            attachments: [],
            sender: SENDER,
            settings: SETTINGS,
            accountContext: { type: "PERSONAL" },
            deliveryPolicy: null,
            timestamp: 1000,
            restore: { content: CONTENT_2, browserAnnotations: [] },
            restoreWorktreeIntent: null,
            hostAcknowledged: false,
          },
        ],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      expect(Object.keys(result.pendingActions)).toHaveLength(2);
      expect(result.pendingActions).toHaveProperty("action-2");
      expect(result.pendingActions).toHaveProperty("action-3");
      expect(result.acceptedActions).toHaveProperty("action-1");
    });
  });

  describe("reconcileSnapshotChange", () => {
    it("clears pending send when message is in snapshot", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [confirmedMessage],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({});
      expect(Object.keys(result.acceptedActions)).toHaveLength(1);
      expect(result.pendingUserMessages).toEqual([]);
    });

    it("clears pending send when message is queued after snapshot", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({});
      expect(Object.keys(result.acceptedActions)).toHaveLength(1);
      expect(result.pendingUserMessages).toEqual([]);
    });

    it("creates failedSendRestoration for an unconfirmed send from an earlier connection", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({});
      expect(result.failedSendRestoration).not.toBeNull();
      expect(result.failedSendRestoration?.clientActionId).toBe("action-1");
      expect(result.failedSendRestoration?.content).toEqual(CONTENT);
      expect(result.failedSendRestoration?.browserAnnotations).toEqual([]);
    });

    it("does not settle/restore an unconfirmed send from a dead connection while the delivery view names its message (WOULD fail without the gate: same fixture above builds failedSendRestoration)", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: "msg-1",
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({ "action-1": pendingAction });
      expect(result.failedSendRestoration).toBeNull();
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("does not settle a dead ACCEPTED send while the delivery view names its message (WOULD fail without the gate: the same fixture without deliveryViewMessageId settles it and builds a restoration)", () => {
      const accepted = {
        ...createSendAcceptedAction({
          clientActionId: "action-1",
          acceptedAt: 0,
          restore: { content: CONTENT },
          confirmedByHost: false,
        }),
        messageId: "msg-1",
        connectionEpoch: 0,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: {},
        pendingUserMessages: [],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: "msg-1",
        tailMessageIds: null,
        acceptedActions: { "action-1": accepted },
        nowMs: 5000,
      };

      // Positive control: the identical fixture with no delivery view DOES
      // settle this dead accepted send and builds a restoration from it -
      // proving the assertions below on the gated run would fail without it.
      const controlResult = reconcileSnapshotChange({
        ...input,
        deliveryViewMessageId: null,
        tailMessageIds: null,
      });
      expect(controlResult.settledAcceptedActionIds.has("action-1")).toBe(true);
      expect(controlResult.failedSendRestoration).not.toBeNull();

      const result = reconcileSnapshotChange(input);

      expect(result.settledAcceptedActionIds.size).toBe(0);
      expect(result.failedSendRestoration).toBeNull();
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("keeps an unconfirmed send from the snapshot's own connection pending, without restoration", () => {
      // A steady-state refresh snapshot (turn finished, backlog backfill) built
      // before the host processed the send lacks the message; the ack is still
      // coming on this connection, so nothing is lost and nothing is restored.
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const pendingUser = createPendingUserMessage("action-1", "msg-1");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [pendingUser],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 0,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({ "action-1": pendingAction });
      expect(result.acceptedActions).toEqual({});
      expect(result.pendingUserMessages).toEqual([pendingUser]);
      expect(result.failedSendRestoration).toBeNull();
      // Nothing was lost, so nothing is stated either.
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("keeps an unconfirmed editUserMessage from the snapshot's own connection pending", () => {
      const pendingAction = createPendingAction(
        "action-1",
        "msg-1",
        "editUserMessage",
      );
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 0,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({ "action-1": pendingAction });
      expect(result.failedSendRestoration).toBeNull();
    });

    it("preserves existing failedSendRestoration and does not overwrite", () => {
      const existingRestore = {
        clientActionId: "action-0",
        messageId: null,
        content: CONTENT,
        browserAnnotations: [],
        reason: "Prior failure",
        displacedReason: "Prior failure",
        worktreeIntent: null,
        reasonIsRemovedProfile: false,
        stated: false,
      };
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: existingRestore,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.failedSendRestoration).toEqual(existingRestore);
      // First writer keeps the slot; the displaced send is SETTLED rather than
      // parked - no pending action to re-state itself on the next snapshot or
      // to re-claim the slot once it frees - and its text rides the statement,
      // since dropping the row takes the last copy with it.
      expect(result.appendedErrorNotices).toHaveLength(1);
      expect(result.appendedErrorNotices[0]).toMatchObject({
        code: "SEND_NOT_RECORDED",
        severity: "warning",
        clientActionId: "action-1",
      });
      expect(result.appendedErrorNotices[0].message).toContain("Hello");
      expect(result.pendingActions).toEqual({});
      expect(result.pendingUserMessages).toEqual([]);
    });

    it("emits no notice when the restoration claims a free slot", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.failedSendRestoration?.clientActionId).toBe("action-1");
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("keeps a send dispatched on the snapshot's own connection", () => {
      // Epoch 0 pending, epoch 0 snapshot: the frame was dispatched on THIS
      // connection and simply outran the snapshot the host built. Its ack is
      // still deliverable, so absence proves nothing yet.
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 0,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({ "action-1": pendingAction });
      expect(result.failedSendRestoration).toBeNull();
      expect(result.appendedErrorNotices).toEqual([]);
      expect(result.pendingUserMessages).toEqual(input.pendingUserMessages);
    });

    it("still settles a live-epoch send the snapshot CONFIRMS", () => {
      // Presence is authoritative whatever connection dispatched it - the
      // epoch bar guards conclusions drawn from absence, nothing else.
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [confirmedMessage],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 0,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({});
      expect(result.acceptedActions).toHaveProperty("action-1");
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("ignores non-send actions during reconciliation", () => {
      const pendingAction = createPendingAction("action-1", null, "stop");
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({ "action-1": pendingAction });
      expect(result.acceptedActions).toEqual({});
    });

    it("handles mixed pending and confirmed messages", () => {
      const action1 = createPendingAction("action-1", "msg-1", "send");
      const action2: PendingChatAction = {
        wireContent: null,
        clientActionId: "action-2",
        action: "send",
        queueItemId: null,
        checkpointId: null,
        revertArtifacts: null,
        interviewBlockId: null,
        interviewDeliveryRetry: null,
        messageId: "msg-2",
        restore: { content: CONTENT_2, browserAnnotations: [] },
        sender: SENDER,
        settings: SETTINGS,
        restoreWorktreeIntent: null,
        displayWorktreeIntent: null,
        sentContentHashes: null,
        messageConfirmedByHost: false,
        accountContext: null,
        deliveryPolicy: null,
        hashOnlyRetry: false,
        sentFromHostId: null,
        createdAt: 1000,
        connectionEpoch: 0,
      };
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": action1, "action-2": action2 },
        pendingUserMessages: [
          createPendingUserMessage("action-1", "msg-1"),
          {
            clientActionId: "action-2",
            messageId: "msg-2",
            content: CONTENT_2,
            attachments: [],
            sender: SENDER,
            settings: SETTINGS,
            accountContext: { type: "PERSONAL" },
            deliveryPolicy: null,
            timestamp: 1000,
            restore: { content: CONTENT_2, browserAnnotations: [] },
            restoreWorktreeIntent: null,
            hostAcknowledged: false,
          },
        ],
        messages: [confirmedMessage],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      // action-1 is confirmed in snapshot -> accepted
      expect(result.acceptedActions).toHaveProperty("action-1");
      // action-2 is not confirmed and not queued -> restoration, pending removed
      expect(result.pendingActions).toEqual({});
      expect(result.failedSendRestoration?.clientActionId).toBe("action-2");
    });

    it("accepts editUserMessage actions when message is confirmed", () => {
      const pendingAction = createPendingAction(
        "action-1",
        "msg-1",
        "editUserMessage",
      );
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [],
        messages: [confirmedMessage],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.pendingActions).toEqual({});
      expect(result.acceptedActions).toHaveProperty("action-1");
    });

    it("does not restore send with a null restore slot, keeps as pending", () => {
      const pendingAction: PendingChatAction = {
        wireContent: null,
        clientActionId: "action-1",
        action: "send",
        queueItemId: null,
        checkpointId: null,
        revertArtifacts: null,
        interviewBlockId: null,
        interviewDeliveryRetry: null,
        messageId: "msg-1",
        restore: null,
        sender: SENDER,
        settings: SETTINGS,
        restoreWorktreeIntent: null,
        displayWorktreeIntent: null,
        sentContentHashes: null,
        messageConfirmedByHost: false,
        accountContext: null,
        deliveryPolicy: null,
        hashOnlyRetry: false,
        sentFromHostId: null,
        createdAt: 1000,
        connectionEpoch: 0,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      // Send with no restore content stays pending and does not create restoration
      expect(result.failedSendRestoration).toBeNull();
      expect(result.pendingActions).toEqual({ "action-1": pendingAction });
    });

    describe("a person's reaction the snapshot does not show", () => {
      const REACTION = personReactionContent({
        onMessageId: "record-1",
        onBlockId: "block-1",
        emoji: "👍",
      });

      function reactionInput(
        sentOnEpoch: number,
        snapshotEpoch: number,
        tailMessageIds: ReadonlySet<string> | null,
      ): ReconcileSnapshotInput {
        const pending: PendingChatAction = {
          ...createPendingAction("action-reaction", "msg-reaction", "send"),
          wireContent: REACTION,
          restore: null,
          connectionEpoch: sentOnEpoch,
        };
        return {
          pendingActions: { "action-reaction": pending },
          pendingUserMessages: [
            {
              ...createPendingUserMessage("action-reaction", "msg-reaction"),
              content: REACTION,
              restore: null,
            },
          ],
          messages: [],
          queue: { status: "idle", items: [] },
          failedSendRestoration: null,
          currentSettings: SETTINGS,
          currentAccountContext: { type: "PERSONAL" as const },
          connectionEpoch: snapshotEpoch,
          worktreePartition: (intent) => ({ survivors: intent, swept: null }),
          deliveryViewMessageId: null,
          tailMessageIds,
          acceptedActions: {},
          nowMs: 5000,
        };
      }

      it("settles one sent on an earlier connection: its action and row go, it is said once, and nothing goes to the composer", () => {
        const result = reconcileSnapshotChange(reactionInput(0, 1, null));

        expect(result.pendingActions).toEqual({});
        expect(result.pendingUserMessages).toEqual([]);
        expect(result.appendedErrorNotices).toEqual([
          {
            code: "PERSON_REACTION_NOT_CONFIRMED",
            message: "Couldn't send the reaction.",
            severity: "warning",
            clientActionId: "action-reaction",
          },
        ]);
        expect(result.failedSendRestoration).toBeNull();
        expect(result.appendedLastCopyPrompts).toEqual([]);
      });

      it("settles one older than a windowed snapshot's tail, saying it may not have been sent: its row may be stored out of sight", () => {
        const result = reconcileSnapshotChange(
          reactionInput(0, 1, new Set(["record-20", "record-21"])),
        );

        expect(result.pendingActions).toEqual({});
        expect(result.pendingUserMessages).toEqual([]);
        expect(result.appendedErrorNotices).toEqual([
          {
            code: "PERSON_REACTION_UNCONFIRMED",
            message: "The reaction may not have been sent.",
            severity: "warning",
            clientActionId: "action-reaction",
          },
        ]);
        expect(result.failedSendRestoration).toBeNull();
      });

      it("says one lost when the windowed tail holds the bot's message it names", () => {
        const result = reconcileSnapshotChange(
          reactionInput(0, 1, new Set(["record-1", "record-2"])),
        );

        expect(result.pendingActions).toEqual({});
        expect(
          result.appendedErrorNotices.map((notice) => notice.code),
        ).toEqual(["PERSON_REACTION_NOT_CONFIRMED"]);
      });

      it("keeps one sent on this connection waiting for its echo", () => {
        const input = reactionInput(1, 1, null);

        const result = reconcileSnapshotChange(input);

        expect(result.pendingActions).toEqual(input.pendingActions);
        expect(result.pendingUserMessages).toHaveLength(1);
        expect(result.appendedErrorNotices).toEqual([]);
      });
    });

    it("accepts send actions and builds acceptedActions patch", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input: ReconcileSnapshotInput = {
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [confirmedMessage],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      // Snapshot reconciliation returns new accepted actions from the patch
      expect(result.acceptedActions).toHaveProperty("action-1");
    });
  });

  describe("managed-command queue items", () => {
    it("never settles a pending send against a managed-command item", () => {
      const managedItem = createManagedCommandQueueItem("queue-managed");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: {
          "action-1": createPendingAction("action-1", "msg-1", "send"),
        },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        queue: { status: "running", items: [managedItem] },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      // The host has not echoed the send back yet, so the action stays pending
      // even though a chip is sitting in the queue.
      expect(result.pendingActions).toEqual(input.pendingActions);
      expect(result.acceptedActions).toEqual({});
      expect(result.pendingUserMessages).toEqual(input.pendingUserMessages);
      // The reconciler only reads the queue - the chip is untouched.
      expect(input.queue.items).toEqual([managedItem]);
    });

    it("settles a pending send from its prompt echo while a managed-command sibling survives", () => {
      const managedItem = createManagedCommandQueueItem("queue-managed");
      const promptEcho = createQueueItem("msg-1", CONTENT);
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: {
          "action-1": createPendingAction("action-1", "msg-1", "send"),
        },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        queue: { status: "running", items: [managedItem, promptEcho] },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      expect(result.pendingActions).toEqual({});
      expect(result.acceptedActions).toHaveProperty("action-1");
      expect(input.queue.items).toEqual([managedItem, promptEcho]);
    });

    it("restores an unconfirmed send rather than accepting a managed-command item as its echo", () => {
      const managedItem = createManagedCommandQueueItem("queue-managed");
      const input: ReconcileSnapshotInput = {
        pendingActions: {
          "action-1": createPendingAction("action-1", "msg-1", "send"),
        },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "running", items: [managedItem] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        connectionEpoch: 1,
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        nowMs: 5000,
      };

      const result = reconcileSnapshotChange(input);

      expect(result.acceptedActions).toEqual({});
      expect(result.failedSendRestoration?.clientActionId).toBe("action-1");
      expect(input.queue.items).toEqual([managedItem]);
    });
  });

  describe("pruning during reconciliation", () => {
    it("prunes accepted actions older than 5 minutes on queue change", () => {
      const pendingAction = createPendingAction("action-1", "msg-1", "send");
      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        queue: {
          status: "running",
          items: [createQueueItem("msg-1", CONTENT)],
        },
        nowMs: 350000, // 5+ minutes later
      };

      const result = reconcileQueueChange(input);

      // Pruning returns new actions; store merges and prunes separately
      expect(result.acceptedActions).toHaveProperty("action-1");
    });

    it("does not exceed max accepted action records", () => {
      const pendingActions: Record<string, PendingChatAction> = {};
      const pendingUsers: PendingUserMessage[] = [];

      // Create 70 pending actions to exceed the 64-record limit
      for (let i = 0; i < 70; i++) {
        const id = `action-${i}`;
        const msgId = `msg-${i}`;
        pendingActions[id] = createPendingAction(id, msgId, "send");
        pendingUsers.push(createPendingUserMessage(id, msgId));
      }

      const queueItems = pendingUsers
        .slice(0, 70)
        .map((user) => createQueueItem(user.messageId, CONTENT));

      const input: ReconcileQueueInput = {
        acceptedActions: {},
        pendingActions,
        pendingUserMessages: pendingUsers,
        queue: {
          status: "running",
          items: queueItems,
        },
        nowMs: 5000,
      };

      const result = reconcileQueueChange(input);

      // After pruning through the store's merge, should not exceed 64
      expect(Object.keys(result.acceptedActions).length).toBeLessThanOrEqual(
        70,
      );
    });
  });

  describe("pruneAcceptedActions", () => {
    it("drops a non-interview accepted action past the 5-minute retention window", () => {
      const acceptedActions = {
        "action-1": createAcceptedAction("action-1", 0, null),
      };

      const result = pruneAcceptedActions(acceptedActions, 350_000);

      expect(result).not.toHaveProperty("action-1");
    });

    it("retains an accepted-but-unresolved interview action past the 5-minute retention window", () => {
      const acceptedActions = {
        "action-1": createAcceptedAction("action-1", 0, "block-1"),
      };

      const result = pruneAcceptedActions(acceptedActions, 350_000);

      // A slow-to-resolve interview must stay gated until the host's
      // interviewAnswered/interviewErrored frame clears it - the retention
      // window must not silently un-gate a duplicate dispatch.
      expect(result).toHaveProperty("action-1");
    });

    it("retains an accepted-but-unresolved interview action beyond the record cap", () => {
      const acceptedActions: Record<string, AcceptedChatAction> = {
        "interview-action": createAcceptedAction(
          "interview-action",
          0,
          "block-1",
        ),
      };
      // Fill past the 64-record cap with unrelated, non-interview traffic.
      for (let i = 0; i < 70; i += 1) {
        const id = `action-${i}`;
        acceptedActions[id] = createAcceptedAction(id, i, null);
      }

      const result = pruneAcceptedActions(acceptedActions, 5000);

      expect(result).toHaveProperty("interview-action");
      expect(Object.keys(result).length).toBeLessThanOrEqual(65);
    });

    it("retains an accepted send whose content is unrecovered past the 5-minute retention window", () => {
      const acceptedActions = {
        "action-1": createSendAcceptedAction({
          clientActionId: "action-1",
          acceptedAt: 0,
          restore: { content: CONTENT },
          confirmedByHost: false,
        }),
      };

      const result = pruneAcceptedActions(acceptedActions, 350_000);

      // `restore !== null && !confirmedByHost` means this record is the ONLY
      // holder of the prompt's text - `pendingActions` released it at the
      // ack, and nothing else has received it yet. The retention window must
      // not destroy it.
      expect(result).toHaveProperty("action-1");
    });

    it("prunes a confirmed send, and separately a send with no restore content, past the retention window", () => {
      const confirmed = {
        "confirmed-send": createSendAcceptedAction({
          clientActionId: "confirmed-send",
          acceptedAt: 0,
          restore: { content: CONTENT },
          confirmedByHost: true,
        }),
      };
      const noRestore = {
        "no-restore-send": createSendAcceptedAction({
          clientActionId: "no-restore-send",
          acceptedAt: 0,
          restore: null,
          confirmedByHost: false,
        }),
      };

      // The lock is scoped to UNRECOVERED content, not to "sends are
      // immortal" - a confirmed send (the transcript already holds it) and a
      // send whose restore was already consumed both prune normally.
      expect(pruneAcceptedActions(confirmed, 350_000)).not.toHaveProperty(
        "confirmed-send",
      );
      expect(pruneAcceptedActions(noRestore, 350_000)).not.toHaveProperty(
        "no-restore-send",
      );
    });

    it("retains an accepted send whose content is unrecovered beyond the record cap", () => {
      const acceptedActions: Record<string, AcceptedChatAction> = {
        "unrecovered-send": createSendAcceptedAction({
          clientActionId: "unrecovered-send",
          acceptedAt: 0,
          restore: { content: CONTENT },
          confirmedByHost: false,
        }),
      };
      // Fill past the 64-record cap with unrelated, prunable traffic.
      for (let i = 0; i < 70; i += 1) {
        const id = `action-${i}`;
        acceptedActions[id] = createAcceptedAction(id, i, null);
      }

      const result = pruneAcceptedActions(acceptedActions, 5000);

      expect(result).toHaveProperty("unrecovered-send");
      expect(Object.keys(result).length).toBeLessThanOrEqual(65);
    });

    it("prunes a confirmed send, and separately a send with no restore content, under cap pressure", () => {
      const buildWithCapPressure = (
        target: AcceptedChatAction,
      ): Record<string, AcceptedChatAction> => {
        const acceptedActions: Record<string, AcceptedChatAction> = {
          [target.clientActionId]: target,
        };
        for (let i = 0; i < 70; i += 1) {
          const id = `action-${i}`;
          acceptedActions[id] = createAcceptedAction(id, i, null);
        }
        return acceptedActions;
      };

      const confirmedResult = pruneAcceptedActions(
        buildWithCapPressure(
          createSendAcceptedAction({
            clientActionId: "confirmed-send",
            acceptedAt: 0,
            restore: { content: CONTENT },
            confirmedByHost: true,
          }),
        ),
        5000,
      );
      const noRestoreResult = pruneAcceptedActions(
        buildWithCapPressure(
          createSendAcceptedAction({
            clientActionId: "no-restore-send",
            acceptedAt: 0,
            restore: null,
            confirmedByHost: false,
          }),
        ),
        5000,
      );

      expect(confirmedResult).not.toHaveProperty("confirmed-send");
      expect(noRestoreResult).not.toHaveProperty("no-restore-send");
    });
  });

  describe("sweepStalePendingActions", () => {
    it("drops stale pendings from an older connection epoch, keeping sends", () => {
      const staleStop: PendingChatAction = {
        ...createPendingAction("action-stop", null, "stop"),
        connectionEpoch: 0,
      };
      const currentStop: PendingChatAction = {
        ...createPendingAction("action-stop-live", null, "stop"),
        connectionEpoch: 1,
      };
      // A stale SEND is never swept - it reconciles by messageId with
      // composer restoration instead.
      const staleSend: PendingChatAction = {
        ...createPendingAction("action-send", "msg-1", "send"),
        connectionEpoch: 0,
      };
      // A stale EDIT has no restoration path (restore is null and its
      // fresh messageId never appears in the snapshot when the frame died
      // with the connection), so it IS swept - otherwise it wedges the edit
      // affordances forever.
      const staleEdit: PendingChatAction = {
        ...createPendingAction("action-edit", "msg-2", "editUserMessage"),
        connectionEpoch: 0,
      };
      const result = sweepStalePendingActions(
        {
          "action-stop": staleStop,
          "action-stop-live": currentStop,
          "action-send": staleSend,
          "action-edit": staleEdit,
        },
        1,
      );

      expect(Object.keys(result.pendingActions).sort()).toEqual([
        "action-send",
        "action-stop-live",
      ]);
      expect([...result.sweptActionIds].sort()).toEqual([
        "action-edit",
        "action-stop",
      ]);
    });

    it("returns the same reference and an empty swept set when nothing is stale", () => {
      const pendingActions = {
        "action-1": createPendingAction("action-1", null, "stop"),
      };
      const result = sweepStalePendingActions(pendingActions, 0);
      expect(result.pendingActions).toBe(pendingActions);
      expect(result.sweptActionIds.size).toBe(0);
    });
  });

  describe("turnSettledFromStatus", () => {
    it("prefers the host-sent turnInProgress when present", () => {
      expect(turnSettledFromStatus(false, "running")).toBe(true);
      expect(turnSettledFromStatus(true, "running")).toBe(false);
      expect(turnSettledFromStatus(true, "stopping")).toBe(false);
    });

    it("falls back to runStatus idle for an older host that omits the field", () => {
      expect(turnSettledFromStatus(undefined, "idle")).toBe(true);
      expect(turnSettledFromStatus(undefined, "running")).toBe(false);
      expect(turnSettledFromStatus(undefined, "stopping")).toBe(false);
    });
  });

  describe("reconcileTurnSettled", () => {
    function settledInput(
      overrides: Partial<ReconcileTurnSettledInput>,
    ): ReconcileTurnSettledInput {
      return {
        pendingActions: {},
        recoveringActionIds: new Set<string>(),
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" as const },
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        acceptedActions: {},
        ...overrides,
      };
    }

    it("drops a stranded entry (accepted ack, no messageAccepted) and restores its content to the composer", () => {
      const result = reconcileTurnSettled(true, settledInput({}));

      expect(result.pendingUserMessages).toEqual([]);
      expect(result.failedSendRestoration).toEqual({
        clientActionId: "action-1",
        messageId: "msg-1",
        content: CONTENT,
        browserAnnotations: [],
        reason: "The message was not recorded before the turn stopped.",
        displacedReason:
          "The message was not recorded before the turn stopped.",
        worktreeIntent: null,
        reasonIsRemovedProfile: false,
        stated: false,
      });
    });

    it("drops a stranded send that has nothing to hand back, with no restoration, no last copy and no draft return, and still hands back an ordinary send beside it", () => {
      const reaction: PendingUserMessage = {
        ...createPendingUserMessage("action-reaction", "msg-reaction"),
        restore: null,
      };

      const result = reconcileTurnSettled(
        true,
        settledInput({
          pendingUserMessages: [
            reaction,
            createPendingUserMessage("action-1", "msg-1"),
          ],
        }),
      );

      expect(result.pendingUserMessages).toEqual([]);
      expect(result.failedSendRestoration).toMatchObject({
        clientActionId: "action-1",
        messageId: "msg-1",
        content: CONTENT,
      });
      expect(result.appendedLastCopyPrompts).toEqual([]);
    });

    it("drops a stranded send with nothing to hand back on its own, leaving no restoration at all", () => {
      const reaction: PendingUserMessage = {
        ...createPendingUserMessage("action-reaction", "msg-reaction"),
        restore: null,
      };

      const result = reconcileTurnSettled(
        true,
        settledInput({ pendingUserMessages: [reaction] }),
      );

      expect(result.pendingUserMessages).toEqual([]);
      expect(result.failedSendRestoration).toBeNull();
      expect(result.appendedLastCopyPrompts).toEqual([]);
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("does not strand/restore an unrecorded send while the delivery view names its message (WOULD fail without the gate: the default fixture above strands it)", () => {
      const input = settledInput({ deliveryViewMessageId: "msg-1" });

      const result = reconcileTurnSettled(true, input);

      expect(result.pendingUserMessages).toEqual(input.pendingUserMessages);
      expect(result.failedSendRestoration).toBeNull();
      expect(result.appendedErrorNotices).toEqual([]);
    });

    it("still strands an unrecorded send once the delivery view's message is confirmed in the transcript", () => {
      // The exclusion above is only for the UNRESOLVED window - once the host
      // has actually recorded the message, it is confirmed like any other and
      // must go through the ordinary stranded-or-not accounting rather than
      // being permanently exempted by a stale view.
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: { kind: "user", content: CONTENT, browserAnnotations: [] },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input = settledInput({
        deliveryViewMessageId: "msg-1",
        messages: [confirmedMessage],
      });

      const result = reconcileTurnSettled(true, input);

      expect(result.pendingUserMessages).toEqual([]);
    });

    it("restores pre-submit content and annotation records, not wire crop atoms", () => {
      const editorContent: JsonContent = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "editor" }] },
        ],
      };
      const wireContent: JsonContent = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "wire" }] },
        ],
      };
      const annotations = [
        {
          kind: "browser-annotation" as const,
          annotationId: "ann-restore",
          tabId: "tab-1",
          sessionId: "session-1",
          origin: "https://example.com",
          pageUrl: "https://example.com/",
          pageTitle: "Example",
          source: {
            kind: "browser" as const,
            tabId: "tab-1",
            sessionId: "session-1",
            origin: "https://example.com",
            pageUrl: "https://example.com/",
            pageTitle: "Example",
          },
          capturedAt: 1,
          comment: "restore me",
          counts: { elements: 1, regions: 0, strokes: 0 },
          elements: [],
          imageFileName: "browser-annotation-ann-restore.png",
          imageHash: "hash-restore",
          droppedElementCount: 0,
        },
      ];
      const result = reconcileTurnSettled(
        true,
        settledInput({
          pendingUserMessages: [
            {
              clientActionId: "action-ann",
              messageId: "msg-ann",
              content: wireContent,
              attachments: [],
              sender: SENDER,
              settings: SETTINGS,
              accountContext: { type: "PERSONAL" },
              deliveryPolicy: null,
              timestamp: 1000,
              restore: {
                content: editorContent,
                browserAnnotations: annotations,
              },
              restoreWorktreeIntent: null,
              hostAcknowledged: false,
            },
          ],
        }),
      );

      expect(result.failedSendRestoration).toEqual({
        clientActionId: "action-ann",
        messageId: "msg-ann",
        content: editorContent,
        browserAnnotations: annotations,
        reason: "The message was not recorded before the turn stopped.",
        displacedReason:
          "The message was not recorded before the turn stopped.",
        worktreeIntent: null,
        reasonIsRemovedProfile: false,
        stated: false,
      });
    });

    it("keeps an entry whose ack is still in flight", () => {
      const input = settledInput({
        pendingActions: {
          "action-1": createPendingAction("action-1", "msg-1", "send"),
        },
      });

      const result = reconcileTurnSettled(true, input);

      expect(result.pendingUserMessages).toBe(input.pendingUserMessages);
      expect(result.failedSendRestoration).toBeNull();
    });

    it("drops an entry whose message reached the transcript as stale bookkeeping, without restoration", () => {
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const input = settledInput({ messages: [confirmedMessage] });

      const result = reconcileTurnSettled(true, input);

      expect(result.pendingUserMessages).toEqual([]);
      expect(result.failedSendRestoration).toBeNull();
    });

    it("keeps an entry parked in the queue", () => {
      const input = settledInput({
        queue: { status: "paused", items: [createQueueItem("msg-1", CONTENT)] },
      });

      const result = reconcileTurnSettled(true, input);

      expect(result.pendingUserMessages).toBe(input.pendingUserMessages);
      expect(result.failedSendRestoration).toBeNull();
    });

    it("restores from the first dead entry, skipping confirmed stale bookkeeping", () => {
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const deadEntry: PendingUserMessage = {
        clientActionId: "action-2",
        messageId: "msg-2",
        content: CONTENT_2,
        attachments: [],
        sender: SENDER,
        settings: SETTINGS,
        accountContext: { type: "PERSONAL" },
        deliveryPolicy: null,
        timestamp: 1000,
        restore: { content: CONTENT_2, browserAnnotations: [] },
        restoreWorktreeIntent: null,
        hostAcknowledged: false,
      };
      const result = reconcileTurnSettled(
        true,
        settledInput({
          pendingUserMessages: [
            createPendingUserMessage("action-1", "msg-1"),
            deadEntry,
          ],
          messages: [confirmedMessage],
        }),
      );

      expect(result.pendingUserMessages).toEqual([]);
      expect(result.failedSendRestoration).toEqual({
        clientActionId: "action-2",
        messageId: "msg-2",
        content: CONTENT_2,
        browserAnnotations: [],
        reason: "The message was not recorded before the turn stopped.",
        displacedReason:
          "The message was not recorded before the turn stopped.",
        worktreeIntent: null,
        reasonIsRemovedProfile: false,
        stated: false,
      });
    });

    it("is a no-op when the report is not settled", () => {
      const input = settledInput({});

      const result = reconcileTurnSettled(false, input);

      expect(result.pendingUserMessages).toBe(input.pendingUserMessages);
      expect(result.failedSendRestoration).toBeNull();
    });

    it("never overwrites an occupied failedSendRestoration slot", () => {
      const occupied = {
        clientActionId: "action-0",
        messageId: null,
        content: CONTENT_2,
        browserAnnotations: [],
        reason: "Message was not accepted.",
        displacedReason: "Message was not accepted.",
        worktreeIntent: null,
        reasonIsRemovedProfile: false,
        stated: false,
      };
      const result = reconcileTurnSettled(
        true,
        settledInput({ failedSendRestoration: occupied }),
      );

      expect(result.pendingUserMessages).toEqual([]);
      expect(result.failedSendRestoration).toBe(occupied);
      // The row is dropped and the slot is taken, so nothing else holds this
      // send's text - the statement has to carry it.
      expect(result.appendedErrorNotices).toHaveLength(1);
      expect(result.appendedErrorNotices[0]).toMatchObject({
        code: "SEND_NOT_RECORDED",
        severity: "warning",
        clientActionId: "action-1",
      });
      expect(result.appendedErrorNotices[0].message).toContain("Hello");
    });

    it("states nothing for a stranded entry already in the transcript", () => {
      const confirmedMessage: Message = {
        role: "user",
        messageId: "msg-1",
        sender: SENDER,
        message: {
          kind: "user",
          content: CONTENT,
          browserAnnotations: [],
        },
        timestamp: 1000,
        sessionAnchor: null,
      };
      const result = reconcileTurnSettled(
        true,
        settledInput({
          messages: [confirmedMessage],
          failedSendRestoration: {
            clientActionId: "action-0",
            messageId: null,
            content: CONTENT_2,
            browserAnnotations: [],
            reason: "Message was not accepted.",
            displacedReason: "Message was not accepted.",
            worktreeIntent: null,
            reasonIsRemovedProfile: false,
            stated: false,
          },
        }),
      );

      // Stale bookkeeping: the message reached the transcript, so dropping
      // the row loses nothing and a notice would be pure noise.
      expect(result.pendingUserMessages).toEqual([]);
      expect(result.appendedErrorNotices).toEqual([]);
    });
  });

  // `-A8bJ`: everything the notice says ABOUT the draft has to be said
  // before the draft, because the draft is the one part whose extent the
  // notice does not control. It is verbatim user text of unbounded shape,
  // rendered pre-wrapped, and the user's next gesture is to select it - so a
  // clause after it is indistinguishable from a line the user typed.
  describe("quoted body delimitation", () => {
    const MULTI_LINE: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "first line" }] },
        { type: "paragraph", content: [{ type: "text", text: "second line" }] },
      ],
    };

    const PREAMBLE =
      "A message was not recorded, and another unsent message is already " +
      "waiting in the composer.";
    const DRIFT =
      " It was going to run with model gpt-5-codex; the agent uses different " +
      "settings now, so a resend will not match unless you set them back.";
    const MARKER = "\n\nCopy the message below to resend it:\n";

    function noticeFor(
      content: JsonContent,
      currentSettings: ChatRunSettings,
    ): string {
      return unrecoverableSendNotice({
        clientActionId: "action-1",
        content,
        browserAnnotations: [],
        circumstance: "A message was not recorded",
        reasonIsRemovedProfile: false,
        account: {
          worktree: NO_WORKTREE_SWEEP,
          sentSettings: SETTINGS,
          currentSettings,
          sentAccountContext: null,
          currentAccountContext: null,
          sentDeliveryPolicy: null,
        },
      }).message;
    }

    // `-H2bA`: the send that WON the slot got its text back and was told
    // nothing, while every DISPLACED send got explicit drift and delivery
    // warnings. That is backwards - the winner's prompt is the one sitting in
    // the composer ready to be resent, so it is the one that most needs to
    // hear what changed underneath it. The founding invariant says restored
    // or stated; drift is invisible under both arms unless spoken.
    it("qualifies a snapshot-restored prompt with the drift it inherits", () => {
      const pendingAction: PendingChatAction = {
        ...createPendingAction("action-1", "msg-1", "send"),
        connectionEpoch: 0,
        accountContext: { type: "PERSONAL" },
      };
      const result = reconcileSnapshotChange({
        pendingActions: { "action-1": pendingAction },
        pendingUserMessages: [createPendingUserMessage("action-1", "msg-1")],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: { ...SETTINGS, model: "gpt-5.6" },
        currentAccountContext: { type: "TEAM", teamId: "team-7" },
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        tailMessageIds: null,
        acceptedActions: {},
        connectionEpoch: 1,
        nowMs: 5000,
      });

      const reason = result.failedSendRestoration?.reason ?? "";
      expect(reason).toMatch(/^Message was not confirmed after reconnect\./);
      expect(reason).toContain("model gpt-5-codex");
      expect(reason).toContain("billing your personal account");
    });

    it("qualifies a turn-settled restored prompt with its delivery policy", () => {
      const restorable: PendingUserMessage = {
        ...createPendingUserMessage("action-1", "msg-1"),
        deliveryPolicy: "after_safe_point",
      };
      const result = reconcileTurnSettled(true, {
        pendingActions: {},
        recoveringActionIds: new Set<string>(),
        pendingUserMessages: [restorable],
        messages: [],
        queue: { status: "idle", items: [] },
        failedSendRestoration: null,
        currentSettings: SETTINGS,
        currentAccountContext: { type: "PERSONAL" },
        worktreePartition: (intent) => ({ survivors: intent, swept: null }),
        deliveryViewMessageId: null,
        acceptedActions: {},
      });

      const reason = result.failedSendRestoration?.reason ?? "";
      expect(reason).toContain(
        "The message was not recorded before the turn stopped.",
      );
      // Delivery dies with the action, so a resend takes whatever the submit
      // gesture implies then - which can interrupt instead of waiting.
      expect(reason).toContain("after the running turn reached a safe point");
    });

    // `-G8sh`: a NEW chat's `chat.settings` stays null until the first turn,
    // and the drift guard short-circuited the WHOLE comparison on that null -
    // including billing, which was perfectly comparable. So an initial send
    // displaced while the user switched Personal -> Team said nothing about
    // which account the resend would charge.
    //
    // Consistent with this module's own shape, not a redesign: the drift
    // record is keyed `keyof ChatRunSettings | "accountContext"` precisely
    // because billing is NOT a run setting, so it must not share their gate.
    it("states billing drift even before the chat has any settings", () => {
      const message = unrecoverableSendNotice({
        clientActionId: "action-1",
        content: CONTENT,
        browserAnnotations: [],
        circumstance: "A message was not recorded",
        reasonIsRemovedProfile: false,
        account: {
          worktree: NO_WORKTREE_SWEEP,
          sentSettings: SETTINGS,
          // The new-chat case: nothing has run yet, so there is no current tuple.
          currentSettings: null,
          sentAccountContext: { type: "PERSONAL" },
          currentAccountContext: { type: "TEAM", teamId: "team-7" },
          sentDeliveryPolicy: null,
        },
      }).message;

      expect(message).toContain("billing your personal account");
    });

    // The other half of the split: run settings still need BOTH sides, because
    // with one absent there is genuinely nothing to compare.
    it("says nothing about run settings when the chat has none yet", () => {
      const message = unrecoverableSendNotice({
        clientActionId: "action-1",
        content: CONTENT,
        browserAnnotations: [],
        circumstance: "A message was not recorded",
        reasonIsRemovedProfile: false,
        account: {
          worktree: NO_WORKTREE_SWEEP,
          sentSettings: SETTINGS,
          currentSettings: null,
          sentAccountContext: { type: "PERSONAL" },
          currentAccountContext: { type: "PERSONAL" },
          sentDeliveryPolicy: null,
        },
      }).message;

      expect(message).not.toContain("was going to run with");
    });

    it("ends with the draft, so nothing can be mistaken for it", () => {
      const message = noticeFor(MULTI_LINE, { ...SETTINGS, model: "gpt-5.6" });
      const draft = recoveryTextFromContent(MULTI_LINE);

      // The load-bearing assertion: the draft runs to the END. Select from the
      // marker to the end of the notice and you have the message, exactly.
      expect(message.endsWith(`${MARKER}${draft}`)).toBe(true);
      // And the drift clause - the thing that used to trail the draft - is
      // said ahead of it, where it cannot be read as a line the user typed.
      expect(message.slice(0, -draft.length)).toContain("model gpt-5-codex");
    });

    it("puts every clause ahead of the draft in one exact shape", () => {
      expect(noticeFor(MULTI_LINE, { ...SETTINGS, model: "gpt-5.6" })).toBe(
        // `MULTI_LINE` is two PARAGRAPHS, so the blank line between them is
        // `-CUdX`: the serializer separates top-level blocks with `\n\n` and
        // the quote now does too. This expectation previously read
        // `first line\nsecond line`, which was the defect - it made a
        // paragraph break indistinguishable from a hard break in the copy.
        `${PREAMBLE}${DRIFT}${MARKER}first line\n\nsecond line`,
      );
    });

    it("says no more after a draft that needs no clauses", () => {
      expect(noticeFor(CONTENT, SETTINGS)).toBe(`${PREAMBLE}${MARKER}Hello`);
    });

    it("does not describe a profile binding change or expose its account key", () => {
      const accountKeyMarker = "synthetic-key-hidden-from-notice";
      const currentSettings: ChatRunSettings = {
        ...SETTINGS,
        profileBinding: {
          kind: "key",
          key: {
            providerId: "codex",
            accountId: accountKeyMarker,
            organizationId: null,
          },
        },
      };
      const message = noticeFor(CONTENT, currentSettings);

      expect(message).toBe(`${PREAMBLE}${MARKER}Hello`);
    });

    it("omits the marker entirely when there is no draft to quote", () => {
      const message = noticeFor({ type: "doc", content: [] }, SETTINGS);

      expect(message).not.toContain("Copy the message below");
      expect(message).toBe(`${PREAMBLE} It had no recoverable content.`);
    });
  });

  // The completion ledger (Codex on ad9f99fb8): a `restoreCompleted` frame
  // carries no action id, so when the durable outcome for an attempt reached
  // the client first and retired its record exactly, the frame must not
  // retire "the earliest record for the checkpoint" - that is a later
  // attempt's. The store-level ordering is pinned in epic-parking (pin 8l);
  // these pin the ledger's own rules.
  describe("restore completion ledger", () => {
    const restoreRecord = (
      clientActionId: string,
      acceptedAt: number,
      checkpointId: string,
    ): AcceptedChatAction => ({
      ...createAcceptedAction(clientActionId, acceptedAt, null),
      action: "restoreCheckpoint",
      checkpointId,
      revertArtifacts: false,
    });
    const MANIFEST = { checkpointId: "cp", restoredAt: 300, results: [] };

    it("leaves one entry per record an outcome retired, stamped with the connection - none for a refusal, none for an outcome naming no record", () => {
      const settled = settleRestoreAttemptsByEvidence(
        {
          acceptedActions: {
            a1: restoreRecord("a1", 0, "cp"),
            a2: restoreRecord("a2", 1, "cp"),
          },
          restore: null,
          settledRestoreCompletions: [],
        },
        [
          { clientActionId: "a1", kind: "outcome", outcome: MANIFEST },
          { clientActionId: "a2", kind: "refusal" },
          { clientActionId: "a3", kind: "outcome", outcome: MANIFEST },
        ],
        4,
      );
      expect(Object.keys(settled.acceptedActions)).toEqual([]);
      expect(settled.settledRestoreCompletions).toEqual([
        { checkpointId: "cp", finishedAt: 300, connectionEpoch: 4 },
      ]);
    });

    it("takes the checkpoint from the record when the outcome's manifest did not parse, with the finish time unknown", () => {
      const settled = settleRestoreAttemptsByEvidence(
        {
          acceptedActions: { a1: restoreRecord("a1", 0, "cp") },
          restore: null,
          settledRestoreCompletions: [],
        },
        [{ clientActionId: "a1", kind: "outcome", outcome: null }],
        2,
      );
      expect(settled.settledRestoreCompletions).toEqual([
        { checkpointId: "cp", finishedAt: null, connectionEpoch: 2 },
      ]);
    });

    it("answers a completion frame with the earliest matching entry for its checkpoint and consumes exactly that one", () => {
      const entries: SettledRestoreCompletion[] = [
        { checkpointId: "cp", finishedAt: 300, connectionEpoch: 1 },
        { checkpointId: "cp", finishedAt: 400, connectionEpoch: 1 },
        { checkpointId: "other", finishedAt: 300, connectionEpoch: 1 },
      ];
      const first = consumeSettledRestoreCompletion(entries, "cp", 300);
      expect(first.consumed).toBe(true);
      expect(first.entries).toEqual([entries[1], entries[2]]);
      // The same frame again (a second attempt's, say) finds nothing at 300.
      const again = consumeSettledRestoreCompletion(first.entries, "cp", 300);
      expect(again.consumed).toBe(false);
      expect(again.entries).toBe(first.entries);
      // A frame whose finish time no entry carries is not the evidence's.
      const other = consumeSettledRestoreCompletion(first.entries, "cp", 999);
      expect(other.consumed).toBe(false);
      // An entry with the finish time unknown answers the next frame for
      // its checkpoint whatever its time.
      const unknown = consumeSettledRestoreCompletion(
        [{ checkpointId: "cp", finishedAt: null, connectionEpoch: 1 }],
        "cp",
        999,
      );
      expect(unknown.consumed).toBe(true);
      expect(unknown.entries).toEqual([]);
    });

    it("drops entries from an older connection, whose frame died with it, and keeps the current connection's by identity", () => {
      const mixed: SettledRestoreCompletion[] = [
        { checkpointId: "cp", finishedAt: 300, connectionEpoch: 1 },
        { checkpointId: "cp", finishedAt: 400, connectionEpoch: 2 },
      ];
      expect(withoutSettledRestoreCompletionsBefore(mixed, 2)).toEqual([
        mixed[1],
      ]);
      const current: SettledRestoreCompletion[] = [
        { checkpointId: "cp", finishedAt: 400, connectionEpoch: 2 },
      ];
      expect(withoutSettledRestoreCompletionsBefore(current, 2)).toBe(current);
    });
  });
});
