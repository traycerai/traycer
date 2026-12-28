import {
  giveBackToComposer,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { reconnectPredecessors } from "@/hooks/chats/use-evicted-chat-send";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatAccessVerdict,
  ChatCheckSend,
  ChatSendStatus,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  chatSendConfirmed,
  chatSendSettled,
  createChatSessionStore,
  unconfirmedSendActionIdsOf,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS } from "@/stores/chats/queue-edit-custody";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  beginUnsentEdit,
  keepUnsentMessage,
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  hostWithdrawal,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { windowedSnapshotWith } from "./request-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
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
  readonly line: { checks: boolean; fail: boolean };
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  readonly resnapshots: number[];
  readonly factoryCalls: number[];
  readonly wakes: number[];
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  const line = { checks: false, fail: false };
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
          if (line.fail && frame.kind === "checkSend")
            throw new Error("closed");
          sent.push(frame);
        },
        sendCheckProtocolSupported: () => line.checks,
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
    line,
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
          prepare: (dispatch) => dispatch(sendable(CONTENT)),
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
              prepare: (dispatch) => dispatch(sendable(CONTENT)),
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
        prepare: (dispatch) => dispatch(sendable(CONTENT)),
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

function ready(chat: Harness, accessVerdict: ChatAccessVerdict) {
  const frame = windowedSnapshotWith(
    { epicId: EPIC_ID, chatId: CHAT_ID, userId: OWNER_ID },
    { role: "owner", canAct: true },
    [],
  );
  chat.callbacks().onWindowedSnapshot({
    ...frame,
    snapshot: {
      ...frame.snapshot,
      chatRole: { kind: "bot" },
      accessVerdict,
      publication: { kind: "published" },
    },
  });
}

function openCurrent() {
  harness = createHarness();
  harness.line.checks = true;
  harness.callbacks().onConnectionStatus("open", null, null, null);
  ready(harness, { kind: "allowed" });
  return harness;
}

function reconnect(chat: Harness) {
  chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
  chat.callbacks().onConnectionStatus("open", null, null, null);
  ready(chat, { kind: "allowed" });
}

function lastCheck(chat: Harness) {
  const check = chat.sent.findLast((frame) => frame.kind === "checkSend");
  if (!check) throw new Error("Expected a delivery check");
  return check;
}

function answer(
  chat: Harness,
  check: ChatCheckSend,
  status: ChatSendStatus["status"],
) {
  chat.callbacks().onSendStatus?.({
    kind: "sendStatus",
    hasBinaryPayload: false,
    epicId: check.epicId,
    chatId: check.chatId,
    requestId: check.requestId,
    target: check.target,
    status,
  });
}

describe("read-only settlement of a lost send", () => {
  beforeEach(() => {
    const { contextMetadata } = useAuthStore.getState();
    useAuthStore.setState({
      contextMetadata: { userId: OWNER_ID, username: "Owner" },
    });
    return () => useAuthStore.setState({ contextMetadata });
  });

  it("checks once when a grant follows an updating snapshot without a new subscription", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    const stream = chat.callbacks();
    stream.onConnectionStatus("reconnecting", null, null, null);
    stream.onConnectionStatus("open", null, null, null);
    ready(chat, { kind: "refused", code: "updating" });
    const checks = () =>
      chat.sent.filter((frame) => frame.kind === "checkSend");
    expect(checks()).toHaveLength(0);
    const grant = () =>
      stream.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      });
    grant();
    grant();
    expect(checks()).toHaveLength(1);
    expect(lastCheck(chat).target).toEqual(target);
    answer(chat, lastCheck(chat), "accepted");
    await vi.waitFor(() =>
      expect(
        chatSendConfirmed(chat.handle.store.getState(), target.messageId),
      ).toBe(true),
    );
    expect(sendFrames(chat)).toHaveLength(1);
  });

  it("keeps an ack-only send uncertain across a downgrade and checks it once support returns", () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    ackSend(chat, target, "accepted");
    chat.line.checks = false;
    reconnect(chat);
    expect(chat.handle.store.getState().failedSendRestoration).toBeNull();
    expect(readUnsentMessage(target.messageId)?.unconfirmedActionId).toBe(
      target.clientActionId,
    );
    expect(chat.sent.some((frame) => frame.kind === "checkSend")).toBe(false);
    chat.line.checks = true;
    reconnect(chat);
    expect(lastCheck(chat).target).toEqual(target);
    expect(sendFrames(chat)).toHaveLength(1);
  });

  it("does not check for a different signed-in account", () => {
    const chat = openCurrent();
    const { messageId } = dispatchSend(chat);
    useAuthStore.setState({
      contextMetadata: { userId: "other", username: "Other" },
    });
    reconnect(chat);
    expect(chat.sent.some((frame) => frame.kind === "checkSend")).toBe(false);
    expect(readUnsentMessage(messageId)?.content).toEqual(CONTENT);
    expect(sendFrames(chat)).toHaveLength(1);
  });

  it.each(["accepted", "changed"] as const)(
    "retires only the proven %s send and preserves applicable setup recovery",
    async (status) => {
      const chat = openCurrent();
      const target = dispatchSend(chat);
      const original = chat.sent.find((frame) => frame.kind === "send");
      if (!original) throw new Error("missing original");
      reconnect(chat);
      expect(hostWithdrawal(original)?.aborted).toBe(true);
      expect(hostDispatchIsCurrent(original)).toBe(false);
      const check = lastCheck(chat);
      expect(check.target).toEqual(target);
      const state = chat.handle.store.getState;
      expect(readUnsentMessage(target.messageId)?.content).toEqual(CONTENT);
      answer(chat, check, status);
      await vi.waitFor(() =>
        expect(readUnsentMessage(target.messageId)).toBeNull(),
      );
      expect(chatSendConfirmed(state(), target.messageId)).toBe(true);
      expect(state().pendingUserMessages).toHaveLength(0);
      expect(state().failedSendRestoration).toBeNull();
      expect(state().peekSetupFailedRestoration(target.messageId)).toEqual(
        status === "accepted" ? CONTENT : null,
      );
      expect(sendFrames(chat)).toHaveLength(1);
    },
  );

  it("keeps custody through a frame ack until the message is recorded", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    const { store } = chat.handle;
    const settled = vi.fn();
    const result = chatSendSettled(store, target.messageId, "custody").then(
      settled,
    );
    ackSend(chat, target, "accepted");
    await Promise.resolve();
    expect(chatSendConfirmed(store.getState(), target.messageId)).toBe(false);
    expect(settled).not.toHaveBeenCalled();
    acceptMessage(chat, target);
    await result;
    expect(settled).toHaveBeenCalledExactlyOnceWith("accepted");
  });

  it("retains an ack without a durable row for a check after reconnect", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    ackSend(chat, target, "accepted");
    reconnect(chat);
    const check = lastCheck(chat);
    expect(check.target).toEqual(target);
    answer(chat, check, "changed");
    await vi.waitFor(() =>
      expect(readUnsentMessage(target.messageId)).toBeNull(),
    );
    expect(chat.handle.store.getState().failedSendRestoration).toBeNull();
  });

  it("does not treat a previous connection or a different target as proof", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    reconnect(chat);
    const stale = lastCheck(chat);
    reconnect(chat);
    const check = lastCheck(chat);
    expect(check.requestId).not.toBe(stale.requestId);
    answer(chat, stale, "changed");
    answer(
      chat,
      { ...check, target: { ...target, clientActionId: "other" } },
      "accepted",
    );
    expect(readUnsentMessage(target.messageId)?.content).toEqual(CONTENT);
    answer(chat, check, "accepted");
    await vi.waitFor(() =>
      expect(readUnsentMessage(target.messageId)).toBeNull(),
    );
  });

  it.each([
    "unknown",
    "access",
    "authority",
    "epoch",
    "timeout",
    "downgrade",
    "account",
    "replacement",
    "edit",
    "remove",
  ])("preserves recovery and ignores a late answer after %s", async (why) => {
    const chat = openCurrent();
    const { messageId } = dispatchSend(chat);
    reconnect(chat);
    const check = lastCheck(chat);
    const { store } = chat.handle;
    const original = readUnsentMessage(messageId);
    if (!original) throw new Error("missing manual recovery");
    if (why === "unknown") answer(chat, check, "unknown");
    if (why === "downgrade") chat.line.checks = false;
    if (why === "access") {
      store.setState({ accessVerdict: { kind: "refused", code: "not-owner" } });
      store.setState({ accessVerdict: { kind: "allowed" } });
    }
    if (why === "authority") {
      const { access } = store.getState();
      if (!access) throw new Error("expected authority");
      store.setState({ access: { ...access, ownerUserId: "another" } });
      store.setState({ access });
    }
    if (why === "epoch") {
      const { transcriptWindow } = store.getState();
      store.setState({
        transcriptWindow: {
          ...transcriptWindow,
          epoch: transcriptWindow.epoch + 1,
        },
      });
      store.setState({ transcriptWindow });
    }
    if (why === "timeout")
      vi.advanceTimersByTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    if (why === "replacement") keepUnsentMessage({ ...original });
    if (why === "edit")
      expect(beginUnsentEdit(original)?.offerId).toBe(original.offerId);
    if (why === "account") {
      const { contextMetadata } = useAuthStore.getState();
      useAuthStore.setState({ contextMetadata: null });
      useAuthStore.setState({ contextMetadata });
    }
    if (why === "remove")
      expect(
        await store
          .getState()
          .recoverUnsentMessage(messageId, { kind: "remove" }),
      ).toBe(true);
    const current = readUnsentMessage(messageId);
    answer(chat, check, "accepted");
    await vi.waitFor(() => expect(hostWithdrawal(check)?.aborted).toBe(true));
    expect(readUnsentMessage(messageId)).toBe(current);
    expect(chatSendConfirmed(store.getState(), messageId)).toBe(false);
    expect(sendFrames(chat)).toHaveLength(1);
    if (why === "unknown" || why === "timeout") {
      expect(
        await store.getState().recoverUnsentMessage(messageId, {
          kind: "retry",
          prepare: (dispatch) => dispatch(sendable(CONTENT)),
        }),
      ).toBe(true);
      expect(sendFrames(chat)[1]).toMatchObject(check.target);
    }
  });

  it("checks a snapshot that arrived before open only after this connection opens", () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    chat.callbacks().onConnectionStatus("reconnecting", null, null, null);
    ready(chat, { kind: "allowed" });
    expect(chat.sent.some((frame) => frame.kind === "checkSend")).toBe(false);
    chat.callbacks().onConnectionStatus("open", null, null, null);
    expect(lastCheck(chat).target).toEqual(target);
  });

  it("keeps independent reads alive when retiring another offer reloads storage", async () => {
    const chat = openCurrent();
    const first = dispatchSend(chat);
    const second = dispatchSend(chat);
    reconnect(chat);
    const checks = chat.sent.filter((frame) => frame.kind === "checkSend");
    const one = checks.find(
      (frame) => frame.target.messageId === first.messageId,
    );
    const two = checks.find(
      (frame) => frame.target.messageId === second.messageId,
    );
    if (!one || !two) throw new Error("Expected both checks");
    answer(chat, two, "changed");
    await vi.waitFor(() =>
      expect(readUnsentMessage(second.messageId)).toBeNull(),
    );
    expect(hostDispatchIsCurrent(one)).toBe(true);
    answer(chat, one, "accepted");
    await vi.waitFor(() =>
      expect(readUnsentMessage(first.messageId)).toBeNull(),
    );
    expect(sendFrames(chat)).toHaveLength(2);
  });

  it.each([
    "host",
    "chat",
    "task",
    "sender",
    "owner",
    "account",
    "editing",
  ] as const)(
    "leaves a saved row alone on restart with a different %s",
    (why) => {
      const chat = openCurrent();
      const { messageId } = dispatchSend(chat);
      reconnect(chat);
      const original = readUnsentMessage(messageId);
      if (!original) throw new Error("missing saved send");
      chat.handle.dispose();
      const changes = {
        host: { hostId: "other" },
        chat: { chatId: "other" },
        task: { epicId: "other" },
        sender: { sender: { type: "user", userId: "other" } },
        owner: { sendOwnerUserId: "other" },
        account: { userId: "other" },
        editing: { editing: true },
      } as const;
      expect(keepUnsentMessage({ ...original, ...changes[why] })).toBe(true);
      const next = openCurrent();
      expect(next.sent.some((frame) => frame.kind === "checkSend")).toBe(false);
      expect(readUnsentMessage(messageId)).toMatchObject(changes[why]);
      expect(sendFrames(next)).toHaveLength(0);
    },
  );

  it("rejects an old answer after reopening the same saved send", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    reconnect(chat);
    const previous = lastCheck(chat);
    chat.handle.dispose();
    const next = openCurrent();
    const fresh = lastCheck(next);
    expect(fresh.target).toEqual(target);
    answer(next, previous, "accepted");
    expect(readUnsentMessage(target.messageId)?.content).toEqual(CONTENT);
    answer(next, fresh, "changed");
    await vi.waitFor(() =>
      expect(readUnsentMessage(target.messageId)).toBeNull(),
    );
    expect(sendFrames(next)).toHaveLength(0);
  });

  it("leaves the existing controls usable after a failed check write", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    chat.line.fail = true;
    reconnect(chat);
    const state = chat.handle.store.getState();
    expect(state.checkingOffers?.size).toBe(0);
    expect(readUnsentMessage(target.messageId)?.content).toEqual(CONTENT);
    expect(
      await state.recoverUnsentMessage(target.messageId, { kind: "remove" }),
    ).toBe(true);
    expect(readUnsentMessage(target.messageId)).toBeNull();
    expect(sendFrames(chat)).toHaveLength(1);
  });

  it("leaves an independent handback untouched when the host confirms a different send", async () => {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    reconnect(chat);
    const check = lastCheck(chat);
    const { store } = chat.handle;
    const other = dispatchSend(chat);
    ackSend(chat, other, "rejected");
    const handback = store.getState().failedSendRestoration;
    expect(handback?.clientActionId).toBe(other.clientActionId);
    answer(chat, check, "changed");
    await vi.waitFor(() =>
      expect(readUnsentMessage(target.messageId)).toBeNull(),
    );
    expect(store.getState().failedSendRestoration).toBe(handback);
  });

  it("does not check a refused send or a downgraded stream", () => {
    const chat = openCurrent();
    const refused = dispatchSend(chat);
    ackSend(chat, refused, "rejected");
    reconnect(chat);
    expect(chat.sent.some((frame) => frame.kind === "checkSend")).toBe(false);
    const send = dispatchSend(chat);
    chat.line.checks = false;
    reconnect(chat);
    expect(chat.sent.some((frame) => frame.kind === "checkSend")).toBe(false);
    expect(readUnsentMessage(send.messageId)?.unconfirmedActionId).toBe(
      send.clientActionId,
    );
  });

  it.each([true, false])(
    "does not replay speech sent on the receipt line when the new stream supports checks = %s",
    (checks) => {
      const chat = openCurrent();
      chat.handle.store.getState().sendMessage({
        content: sendable(CONTENT),
        sender: { type: "user", userId: OWNER_ID },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: null,
        spoken: true,
      });
      const first = sendFrames(chat)[0];
      chat.line.checks = checks;
      reconnect(chat);
      expect(hostWithdrawal(first)?.aborted).toBe(true);
      expect(sendFrames(chat)).toHaveLength(1);
      if (checks) answer(chat, lastCheck(chat), "unknown");
      else
        expect(chat.sent.some((frame) => frame.kind === "checkSend")).toBe(
          false,
        );
      expect(sendFrames(chat)).toHaveLength(1);
    },
  );

  const address = { userId: OWNER_ID, epicId: EPIC_ID, chatId: CHAT_ID };
  const turn = (chat: Harness, busy: boolean) =>
    chat.callbacks().onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: busy ? "running" : "idle",
      activeTurn: null,
      turnInProgress: busy,
      sendWouldQueue: busy,
    });

  async function lostRetry(queued: boolean) {
    const chat = openCurrent();
    const target = dispatchSend(chat);
    reconnect(chat);
    const check = lastCheck(chat);
    answer(chat, check, "unknown");
    if (queued) turn(chat, true);
    const { store } = chat.handle;
    const retry = () =>
      store.getState().recoverUnsentMessage(target.messageId, {
        kind: "retry",
        prepare: (dispatch) => dispatch(sendable(CONTENT)),
      });
    expect(await retry()).toBe(true);
    expect(sendFrames(chat)).toHaveLength(2);
    return { chat, store, target, check, retry };
  }

  // Each column is an event applied to a fresh instance of the row's state.
  // Values count the actual manual retry and draft, and test B's predecessor list.
  const events = [
    "ack",
    "proof",
    "unknown",
    "idle",
    "snapshot",
    "reconnect",
    "reload",
    "timeout",
    "edit",
    "remove",
    "retry",
  ] as const;
  const held = { copies: 0, free: false };
  const uncertain = { copies: 1, free: false };
  const draft = { copies: 1, free: true };
  const done = { copies: 0, free: true };
  type Event = (typeof events)[number];
  type Result = { copies: number; free: boolean };
  function row(base: Result, exceptions: Partial<Record<Event, Result>>) {
    return events.map((event) => ({
      event,
      expected: exceptions[event] ?? base,
    }));
  }
  const lost = { reconnect: uncertain, reload: uncertain, timeout: uncertain };
  const table = {
    sending: row(held, { proof: done, ...lost }),
    acked: row(held, { proof: done, idle: draft, snapshot: draft, ...lost }),
    proven: row(done, {}),
    uncertain: row(uncertain, {
      proof: done,
      edit: draft,
      remove: done,
      retry: held,
    }),
    handedBack: row(draft, {}),
    edited: row(draft, {}),
    removed: row(done, {}),
  };
  const cases = Object.entries(table).flatMap(([stage, outcomes]) =>
    outcomes.map((outcome) => ({ stage, ...outcome })),
  );

  it.each(cases)(
    "$stage → $event keeps one owner for A and the right order for B",
    async ({ stage, event, expected }) => {
      useComposerDraftStore.getState().clearDraft(address);
      const attempt = await lostRetry(false);
      let chat = attempt.chat;
      const { target, check } = attempt;
      const { messageId } = target;
      const state = () => chat.handle.store.getState();
      const edit = () =>
        state().recoverUnsentMessage(messageId, {
          kind: "edit",
          prepareRestore: (message) => () =>
            giveBackToComposer(
              address,
              message.restoreContent,
              message.browserAnnotations,
            ),
        });
      const remove = () =>
        state().recoverUnsentMessage(messageId, { kind: "remove" });
      const handBack = () => {
        const slot = state().failedSendRestoration;
        if (
          slot &&
          giveBackToComposer(address, slot.content, slot.browserAnnotations)
        )
          state().ackFailedSendRestoration(slot.clientActionId);
      };
      const enterStage = async () => {
        if (stage !== "sending") ackSend(chat, target, "accepted");
        if (stage === "proven") acceptMessage(chat, target);
        if (stage === "handedBack") {
          turn(chat, false);
          handBack();
        }
        if (
          stage === "uncertain" ||
          stage === "edited" ||
          stage === "removed"
        ) {
          reconnect(chat);
          if (stage !== "uncertain" || event !== "unknown")
            answer(chat, lastCheck(chat), "unknown");
          if (stage === "edited") expect(await edit()).toBe(true);
          if (stage === "removed") expect(await remove()).toBe(true);
        }
      };
      await enterStage();
      // Let the previous recovery grant finish releasing before the next user event.
      await vi.advanceTimersByTimeAsync(0);
      const actions = {
        ack: () => ackSend(chat, target, "accepted"),
        proof: () => acceptMessage(chat, target),
        unknown: () =>
          answer(
            chat,
            stage === "uncertain" ? lastCheck(chat) : check,
            "unknown",
          ),
        idle: () => {
          turn(chat, false);
          handBack();
        },
        snapshot: () => {
          ready(chat, { kind: "allowed" });
          handBack();
        },
        reconnect: () => reconnect(chat),
        reload: async () => {
          chat.handle.dispose();
          await useUnsentMessageStore.persist.rehydrate();
          chat = openCurrent();
        },
        timeout: () =>
          vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS),
        edit,
        remove,
        retry: attempt.retry,
      };
      await actions[event]();
      if (event === "reload" || event === "reconnect") {
        const current = chat.sent.findLast(
          (frame) => frame.kind === "checkSend",
        );
        if (current) answer(chat, current, "unknown");
      }
      await vi.advanceTimersByTimeAsync(0);
      // Count a retry only if the real recovery grant reaches preparation.
      // Do not send a frame during the measurement.
      let copies =
        readComposerDraftSnapshot(address).content.content?.filter(
          (block) => block.content?.[0]?.text === "hello host",
        ).length ?? 0;
      await state().recoverUnsentMessage(messageId, {
        kind: "retry",
        prepare: () => {
          copies++;
          return false;
        },
      });
      const free = !reconnectPredecessors(state(), address).includes(messageId);
      const sends = event === "reload" ? 0 : 2;
      const manual = event === "retry" && stage === "uncertain";
      expect({ copies, free, sends: sendFrames(chat).length }).toEqual({
        ...expected,
        sends: sends + Number(manual),
      });
    },
  );

  it.each(["idle", "snapshot", "setup"] as const)(
    "transfers the retry to the box only once on %s",
    async (kind) => {
      const { store, chat, target, retry } = await lostRetry(false);
      ackSend(chat, target, "accepted");
      const done = chatSendSettled(store, target.messageId, "retry");
      if (kind === "idle") turn(chat, false);
      if (kind === "snapshot") ready(chat, { kind: "allowed" });
      if (kind === "setup")
        expect(
          store.getState().takeSetupFailedRestoration(target.messageId),
        ).toEqual(CONTENT);
      else {
        expect(store.getState().failedSendRestoration?.content).toEqual(
          CONTENT,
        );
        expect(readUnsentMessage(target.messageId)?.content).toEqual(CONTENT);
        store.getState().ackFailedSendRestoration(target.clientActionId);
      }
      expect(await done).toBe("refused");
      expect(readUnsentMessage(target.messageId)).toBeNull();
      expect(await retry()).toBe(false);
      expect(sendFrames(chat)).toHaveLength(2);
    },
  );

  it.each(["new offer", "failed handback"] as const)(
    "does not withdraw the row after %s",
    async (scenario) => {
      const { store, chat, target } = await lostRetry(false);
      ackSend(chat, target, "accepted");
      turn(chat, false);
      const saved = readUnsentMessage(target.messageId);
      if (!saved) throw new Error("Missing retry");
      if (scenario === "new offer") {
        expect(keepUnsentMessage(saved)).toBe(true);
        store.getState().ackFailedSendRestoration(target.clientActionId);
        expect(readUnsentMessage(target.messageId)?.offerId).not.toBe(
          saved.offerId,
        );
      } else store.getState().stateFailedSendRestoration(target.clientActionId);
      expect(readUnsentMessage(target.messageId)?.content).toEqual(CONTENT);
    },
  );

  it("leaves the new retry alone when the previous deadline fires", async () => {
    const { store, chat, target, retry } = await lostRetry(false);
    ackSend(chat, target, "accepted");
    await vi.advanceTimersByTimeAsync(1000);
    reconnect(chat);
    answer(chat, lastCheck(chat), "unknown");
    expect(await retry()).toBe(true);
    ackSend(chat, target, "accepted");
    await vi.advanceTimersByTimeAsync(
      UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS - 1000,
    );
    expect(
      await store
        .getState()
        .recoverUnsentMessage(target.messageId, { kind: "remove" }),
    ).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(
      await store
        .getState()
        .recoverUnsentMessage(target.messageId, { kind: "remove" }),
    ).toBe(true);
    expect(sendFrames(chat)).toHaveLength(3);
  });

  it.each([true, false])(
    "returns the controls at the original deadline after ack, queued = %s",
    async (queued) => {
      const { store, chat, target } = await lostRetry(queued);
      await vi.advanceTimersByTimeAsync(
        UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS - 1,
      );
      ackSend(chat, target, "accepted");
      const settled = chatSendSettled(store, target.messageId, "retry");
      expect(
        await store
          .getState()
          .recoverUnsentMessage(target.messageId, { kind: "remove" }),
      ).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled).toBe("refused");
      expect(store.getState().pendingUserMessages).toHaveLength(0);
      expect(store.getState().queue.items).toHaveLength(0);
      expect(chatSendConfirmed(store.getState(), target.messageId)).toBe(false);
      expect(
        await store
          .getState()
          .recoverUnsentMessage(target.messageId, { kind: "remove" }),
      ).toBe(true);
      expect(sendFrames(chat)).toHaveLength(2);
    },
  );
});
