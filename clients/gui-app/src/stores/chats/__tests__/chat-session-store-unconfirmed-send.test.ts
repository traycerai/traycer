import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  chatSendSettled,
  createChatSessionStore,
  unconfirmedSendActionIdsOf,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS } from "@/stores/chats/queue-edit-custody";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import { windowedSnapshotWith } from "./request-test-support";
import { appLogger } from "@/lib/logger";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A send the host has not answered for the display deadline stops CLAIMING it
 * is on its way - and only that. Nothing is rejected, nothing is retransmitted,
 * and the pending action keeps every id and byte it was dispatched with.
 */

const EPIC_ID = "epic-unconfirmed";
const CHAT_ID = "chat-unconfirmed";
const OWNER_ID = "owner-unconfirmed";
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
        heldRecordsLine: () => null,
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

function emitSnapshot(
  harness: Harness,
  includedId: string | null,
  allowed: boolean,
): void {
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
        messages:
          includedId === null
            ? [SEEDED_MESSAGE]
            : [SEEDED_MESSAGE, { ...SEEDED_MESSAGE, messageId: includedId }],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: allowed },
      chatRole: { kind: "bot" },
      accessVerdict: allowed
        ? { kind: "allowed" }
        : { kind: "refused", code: "not-owner" },
      publication: { kind: "published" },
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

function openHarness(): Harness {
  const next = createHarness();
  next.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(next, null, true);
  return next;
}

interface DispatchedSend {
  readonly clientActionId: string;
  readonly messageId: string;
}

function dispatchSend(harness: Harness): DispatchedSend {
  harness.handle.store.getState().sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
  const frame = harness.sent.at(-1);
  if (frame?.kind !== "send") throw new Error("expected a send frame");
  return { clientActionId: frame.clientActionId, messageId: frame.messageId };
}

function ackSend(
  harness: Harness,
  send: DispatchedSend,
  status: "accepted" | "rejected",
): void {
  harness.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: send.clientActionId,
    action: "send",
    status,
    reason: status === "rejected" ? "refused" : null,
    code: status === "rejected" ? "SEND_REFUSED" : null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function sendFrames(harness: Harness): ChatSubscribeClientFrame[] {
  return harness.sent.filter((frame) => frame.kind === "send");
}

let harness: Harness | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  harness?.handle.dispose();
  harness = null;
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  vi.useRealTimers();
});

function sendAtMaskBoundary(chat: Harness): DispatchedSend {
  const stream = chat.callbacks();
  // The relay is detached but the stream still reads open until the mask expires.
  vi.advanceTimersByTime(5_000);
  const frame = dispatchSend(chat);
  stream.onConnectionStatus("reconnecting", null, null, "held");
  vi.advanceTimersByTime(10_000);
  stream.onConnectionStatus("open", null, null, "continued");
  expect(sendFrames(chat)).toHaveLength(1);
  stream.onConnectionStatus("reconnecting", null, null, null);
  stream.onConnectionStatus("open", null, null, null);
  return frame;
}

describe("a typed send at the end of the relay mask", () => {
  it.each([
    {
      outcome: "missing after deletion and idle eviction",
      present: false,
      allowed: true,
    },
    { outcome: "present", present: true, allowed: true },
    { outcome: "missing with access denied", present: false, allowed: false },
  ])(
    "never replays a dispatched prompt on reconnect when $outcome",
    async ({ present, allowed }) => {
      harness = openHarness();
      const send = sendAtMaskBoundary(harness);
      // The same transcript and process can outlive the host's action journal.
      emitSnapshot(harness, present ? send.messageId : null, allowed);
      expect(sendFrames(harness)).toHaveLength(1);
      expect(
        harness.handle.store.getState().pendingActions[send.clientActionId],
      ).toBeUndefined();
      if (present) {
        expect(readUnsentMessage(send.messageId)).toBeNull();
        return;
      }
      expect(readUnsentMessage(send.messageId)).toMatchObject({
        content: CONTENT,
        unconfirmedActionId: send.clientActionId,
      });
      const retry = () =>
        harness?.handle.store.getState().recoverUnsentMessage(send.messageId, {
          kind: "retry",
          prepare: (dispatch, { settings }) =>
            dispatch(sendable(CONTENT), settings),
        });
      expect(await retry()).toBe(allowed);
      if (!allowed) {
        expect(sendFrames(harness)).toHaveLength(1);
        emitSnapshot(harness, null, true);
        expect(await retry()).toBe(true);
      }
      expect(sendFrames(harness)).toHaveLength(2);
      expect(sendFrames(harness)[1]).toMatchObject(send);
    },
  );

  it.each(["anchor", "newer", "present"])(
    "requires a press for an absent prompt with a windowed tail ending in %s",
    async (tail) => {
      harness = openHarness();
      const send = sendAtMaskBoundary(harness);
      const frame = windowedSnapshotWith(
        { epicId: EPIC_ID, chatId: CHAT_ID, userId: OWNER_ID },
        { role: "owner", canAct: true },
        [],
      );
      let id = "newer";
      if (tail === "present") id = send.messageId;
      if (tail === "anchor") id = SEEDED_MESSAGE.messageId;
      harness.callbacks().onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          rowCount: 4,
          tail: {
            fromOrdinal: 3,
            messages: [{ ...SEEDED_MESSAGE, messageId: id }],
            events: [],
          },
        },
      });
      expect(sendFrames(harness)).toHaveLength(1);
      expect(readUnsentMessage(send.messageId) === null).toBe(
        tail === "present",
      );
      if (tail !== "present") {
        expect(
          await harness.handle.store
            .getState()
            .recoverUnsentMessage(send.messageId, {
              kind: "retry",
              prepare: (dispatch, { settings }) =>
                dispatch(sendable(CONTENT), settings),
            }),
        ).toBe(true);
        expect(sendFrames(harness)[1]).toMatchObject(send);
      }
    },
  );
});

describe("the deadline of a send that outlived its connection", () => {
  it("leaves one diagnostic line naming the chat, host and connection status, and nothing else", () => {
    const info = vi.spyOn(appLogger, "info");
    harness = openHarness();
    dispatchSend(harness);
    harness.callbacks().onConnectionStatus("closed", null, null, null);
    harness.callbacks().onConnectionStatus("open", null, null, null);

    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);

    const lines = info.mock.calls.filter(
      ([message]) => message === "[chat] send deadline fired after a reconnect",
    );
    expect(lines).toEqual([
      [
        "[chat] send deadline fired after a reconnect",
        {
          chatId: CHAT_ID,
          hostId: HOST_ID,
          connectionStatus: "open",
          reason: "send-from-earlier-connection",
        },
      ],
    ]);
  });

  it("logs nothing for a send that is unconfirmed on its own connection", () => {
    const info = vi.spyOn(appLogger, "info");
    harness = openHarness();
    dispatchSend(harness);

    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);

    expect(
      info.mock.calls.filter(([message]) =>
        message.startsWith("[chat] send deadline"),
      ),
    ).toEqual([]);
  });
});

describe("a send unanswered at the display deadline", () => {
  it("is named unconfirmed while its pending action, content and frame count stay exactly as dispatched", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    const pendingBefore =
      harness.handle.store.getState().pendingActions[send.clientActionId];
    expect(pendingBefore.action).toBe("send");
    expect(
      unconfirmedSendActionIdsOf(harness.handle.store.getState()).has(
        send.clientActionId,
      ),
    ).toBe(false);

    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);

    const state = harness.handle.store.getState();
    expect(unconfirmedSendActionIdsOf(state).has(send.clientActionId)).toBe(
      true,
    );
    const pendingAfter = state.pendingActions[send.clientActionId];
    expect(pendingAfter).toBe(pendingBefore);
    expect(pendingAfter.action).toBe("send");
    expect(pendingAfter.messageId).toBe(send.messageId);
    expect(pendingAfter.wireContent).toEqual(CONTENT);
    expect(state.failedSendRestoration).toBeNull();
    // ONE send frame, ever: nothing retransmitted.
    expect(sendFrames(harness)).toHaveLength(1);
  });

  it("offers Send again on an open stream after each deadline and reuses both ids once per press", async () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    const { store } = harness.handle;
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    const retry = () =>
      store.getState().recoverUnsentMessage(send.messageId, {
        kind: "retry",
        prepare: (dispatch, { settings }) =>
          dispatch(sendable(CONTENT), settings),
      });
    expect(await retry()).toBe(true);
    expect(await retry()).toBe(false);
    expect(sendFrames(harness)).toHaveLength(2);
    expect(sendFrames(harness)[1]).toMatchObject(send);
    const waiting = chatSendSettled(store, send.messageId, "retry");
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS - 1);
    expect(unconfirmedSendActionIdsOf(store.getState()).size).toBe(0);
    vi.advanceTimersByTime(1);
    await waiting;
    expect(
      unconfirmedSendActionIdsOf(store.getState()).has(send.clientActionId),
    ).toBe(true);
    ackSend(harness, send, "accepted");
    expect(await retry()).toBe(false);
    expect(sendFrames(harness)).toHaveLength(2);
  });

  it("leaves the set, with no rejection notice and no second frame, when the accepted ack arrives late", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    expect(
      unconfirmedSendActionIdsOf(harness.handle.store.getState()).has(
        send.clientActionId,
      ),
    ).toBe(true);

    ackSend(harness, send, "accepted");

    const state = harness.handle.store.getState();
    expect(unconfirmedSendActionIdsOf(state).has(send.clientActionId)).toBe(
      false,
    );
    expect(state.errorNotices).toEqual([]);
    expect(state.failedSendRestoration).toBeNull();
    expect(sendFrames(harness)).toHaveLength(1);
  });

  it("never enters the set for a send acked before the deadline", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS - 1);
    ackSend(harness, send, "accepted");

    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);

    const state = harness.handle.store.getState();
    expect(state.unconfirmedSendActionIds.has(send.clientActionId)).toBe(false);
    expect(unconfirmedSendActionIdsOf(state).has(send.clientActionId)).toBe(
      false,
    );
  });

  it("marks an unanswered send at the original deadline even across a connection change", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    const epochAtSend = harness.handle.store.getState().connectionEpoch;
    harness.callbacks().onConnectionStatus("closed", null, null, null);
    harness.callbacks().onConnectionStatus("open", null, null, null);
    expect(harness.handle.store.getState().connectionEpoch).toBeGreaterThan(
      epochAtSend,
    );
    expect(
      harness.handle.store.getState().pendingActions[send.clientActionId],
    ).toBeDefined();

    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);

    expect(
      harness.handle.store
        .getState()
        .unconfirmedSendActionIds.has(send.clientActionId),
    ).toBe(true);
  });
});

function acceptMessage(harness: Harness, send: DispatchedSend): void {
  harness.callbacks().onMessageAccepted({
    kind: "messageAccepted",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    message: {
      role: "user",
      messageId: send.messageId,
      sender: { type: "user", userId: OWNER_ID },
      message: { kind: "user", content: CONTENT, browserAnnotations: [] },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
}

describe("a send the host has named through messageAccepted (finding 7)", () => {
  it("is skipped by the deadline timer when messageAccepted arrived before the ack", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    acceptMessage(harness, send);
    // The action is still pending (no ack), and the host has confirmed it.
    const pending =
      harness.handle.store.getState().pendingActions[send.clientActionId];
    expect(pending.action).toBe("send");
    expect(pending.messageConfirmedByHost).toBe(true);

    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);

    expect(
      harness.handle.store
        .getState()
        .unconfirmedSendActionIds.has(send.clientActionId),
    ).toBe(false);
  });

  it("drops out of unconfirmedSendActionIdsOf when messageAccepted arrives after the deadline, though the raw set still holds the id", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    expect(
      unconfirmedSendActionIdsOf(harness.handle.store.getState()).has(
        send.clientActionId,
      ),
    ).toBe(true);

    acceptMessage(harness, send);

    const state = harness.handle.store.getState();
    expect(state.unconfirmedSendActionIds.has(send.clientActionId)).toBe(true);
    expect(unconfirmedSendActionIdsOf(state).has(send.clientActionId)).toBe(
      false,
    );
  });
});

describe("checkSendDelivery", () => {
  it("wakes the transport without dispatching a send, closing the stream or touching the transcript or the pending send", () => {
    harness = openHarness();
    const send = dispatchSend(harness);
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    const before = harness.handle.store.getState();
    const pendingBefore = before.pendingActions[send.clientActionId];
    expect(before.snapshotLoaded).toBe(true);
    expect(before.messages.map((m) => m.messageId)).toEqual(["seeded-message"]);
    const factoryCallsBefore = harness.factoryCalls.length;
    expect(harness.wakes).toHaveLength(0);

    harness.handle.store.getState().checkSendDelivery();

    // It DID something: the transport was woken (this harness is a legacy
    // line, which has no resnapshot to ask).
    expect(harness.wakes).toHaveLength(1);
    expect(sendFrames(harness)).toHaveLength(1);
    const state = harness.handle.store.getState();
    expect(state.snapshotLoaded).toBe(true);
    expect(state.connectionStatus).toBe("open");
    expect(state.messages.map((m) => m.messageId)).toEqual(["seeded-message"]);
    expect(state.pendingActions[send.clientActionId]).toBe(pendingBefore);
    expect(pendingBefore.messageId).toBe(send.messageId);
    // No re-subscribe either: a retry would have built a new stream client.
    expect(harness.factoryCalls).toHaveLength(factoryCallsBefore);
  });
});
