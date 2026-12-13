import { beforeEach, describe, expect, it } from "vitest";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * A send the host refuses. A typed one comes back into the message box with a
 * notice, as it always has. A person's reaction to a bot's message never was
 * text in the box: its refusal is said, in the host's words, and nothing comes
 * back or is kept as a last copy; its mark goes with its row.
 */

const EPIC_ID = "epic-reaction-refusal";
const CHAT_ID = "chat-reaction-refusal";
const OWNER_ID = "owner-reaction-refusal";
const HOST_ID = "host-a";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "hello host" }] },
  ],
};

const SEEDED_MESSAGE: Message = {
  role: "user",
  messageId: "seeded-message",
  sender: { type: "user", userId: OWNER_ID },
  message: { kind: "user", content: CONTENT, browserAnnotations: [] },
  timestamp: 1,
  sessionAnchor: null,
};

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  readonly resnapshots: number[];
  readonly factoryCalls: number[];
  readonly wakes: number[];
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  const sent: ChatSubscribeClientFrame[] = [];
  const resnapshots: number[] = [];
  const factoryCalls: number[] = [];
  const wakes: number[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: () => {
      wakes.push(wakes.length);
    },
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      factoryCalls.push(factoryCalls.length);
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => {
          resnapshots.push(resnapshots.length);
        },
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    sent,
    resnapshots,
    factoryCalls,
    wakes,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function emitSnapshot(harness: Harness): void {
  harness.callbacks().onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: "Host Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [SEEDED_MESSAGE],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
        lastDeliveredRolesDigest: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

const REACTION_CONTENT = personReactionContent({
  onMessageId: "record-1",
  onBlockId: "block-1",
  emoji: "👍",
});

function openHarness(): Harness {
  const next = createHarness();
  next.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(next);
  return next;
}

interface DispatchedSend {
  readonly clientActionId: string;
}

/** A typed send, as the composer's: it carries the copy it hands back if it fails. */
function dispatchSend(harness: Harness, content: JsonContent): DispatchedSend {
  harness.handle.store.getState().sendMessage({
    content,
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  return sentAction(harness);
}

/** A person's reaction, as production sends it: no restore copy, nothing of the composer's. */
function dispatchReaction(harness: Harness): DispatchedSend {
  harness.handle.store.getState().sendMessage({
    content: REACTION_CONTENT,
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: null,
  });
  return sentAction(harness);
}

function sentAction(harness: Harness): DispatchedSend {
  const frame = harness.sent.at(-1);
  if (frame?.kind !== "send") throw new Error("expected a send frame");
  return { clientActionId: frame.clientActionId };
}

function refuse(
  harness: Harness,
  send: DispatchedSend,
  reason: string | null,
): void {
  harness.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: send.clientActionId,
    action: "send",
    status: "rejected",
    reason,
    code: "ACTION_REJECTED",
    backgroundStopTaskIds: [],
    token: null,
  });
}

let harness: Harness;

beforeEach(() => {
  harness = openHarness();
});

describe("a refused send", () => {
  it("leaves nothing to restore for a reaction, says the host's reason in one warning, and keeps no last copy", () => {
    const before = harness.handle.store.getState();
    const send = dispatchReaction(harness);

    refuse(harness, send, "That message is not in this conversation.");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts).toEqual(before.lastCopyPrompts);
    const notices = state.errorNotices.filter(
      (notice) => notice.clientActionId === send.clientActionId,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ severity: "warning" });
    expect(notices[0]?.message).toContain(
      "That message is not in this conversation.",
    );
    expect(state.pendingUserMessages).toEqual([]);
  });

  it("says a refused reaction failed as a reaction when the host gives no reason", () => {
    const send = dispatchReaction(harness);

    refuse(harness, send, null);

    const notices = harness.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.clientActionId === send.clientActionId,
      );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      severity: "warning",
      message: "Couldn't send the reaction.",
    });
  });

  it("hands the composer nothing for a refused reaction: no restoration, no last copy, no pending row", () => {
    const before = harness.handle.store.getState();
    const send = dispatchReaction(harness);
    expect(harness.handle.store.getState().pendingUserMessages).toHaveLength(1);
    expect(
      harness.handle.store.getState().pendingUserMessages[0]?.restore,
    ).toBeNull();

    refuse(harness, send, "Not today.");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBe(before.failedSendRestoration);
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts).toEqual(before.lastCopyPrompts);
    expect(state.pendingUserMessages).toEqual([]);
  });

  it("does not take the slot from a typed send refused earlier, nor give a reaction's refusal a restoration beside it", () => {
    const typed = dispatchSend(harness, CONTENT);
    refuse(harness, typed, "Typed refusal.");
    const held = harness.handle.store.getState().failedSendRestoration;
    expect(held).not.toBeNull();

    const reaction = dispatchReaction(harness);
    refuse(harness, reaction, "Reaction refusal.");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBe(held);
    expect(
      state.errorNotices.some(
        (notice) =>
          notice.clientActionId === reaction.clientActionId &&
          notice.message.includes("Reaction refusal."),
      ),
    ).toBe(true);
  });

  it("still restores a typed send, with a notice, as before", () => {
    const send = dispatchSend(harness, CONTENT);

    refuse(harness, send, "Typed refusal.");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toMatchObject({
      clientActionId: send.clientActionId,
      content: CONTENT,
      reason: "Typed refusal.",
    });
    expect(
      state.errorNotices.some(
        (notice) => notice.clientActionId === send.clientActionId,
      ),
    ).toBe(true);
  });
});
