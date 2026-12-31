/**
 * The withdrawn-opening lifecycle at the `chat-session-store.ts` level. An
 * opening prompt is either sent or back in the composer, and the host's
 * delivery view (`chat.subscribe@1.15`) is the ONE restorer for a message it
 * names, in any phase - every local copy stands aside for it.
 *
 * Covers:
 *  - the synchronous drop: every local copy of a withdrawn opening disappears
 *    in the SAME update that seats the withdrawal, via `onMessageDeliveryChanged`
 *    and via an ordinary `onSnapshot` fold. (The third seating path - the
 *    windowed/deferred seat - has its own dedicated test in
 *    `chat-session-store-message-delivery-deferred-snapshot.test.ts`, which
 *    already owns that harness.)
 *  - recovery suppressed while the view names a message:
 *    `takeSetupFailedRestoration` and a rejected `send`.
 *  - `peekMessageDeliveryRestoration`'s take gates (read with `takeRestoration`).
 *  - the `messageDeliveryRestored` acknowledgement marker, including its
 *    localStorage-backed persistence across a reload (the coordinator's
 *    "duplicate merge after reload" fix).
 *
 * jsdom does NOT clear localStorage between tests in one file - every test
 * that restores or acknowledges resets it in beforeEach/afterEach.
 */
import {
  chatPictureScope,
  rememberSentPictures,
  withSentPictures,
} from "@/lib/attachments/sent-chat-pictures";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type MessageDeliveryRestoration,
} from "@/stores/chats/chat-session-store";
import { SEND_RESTORED_NOTICE_CODE } from "@/stores/chats/chat-queue-reconciler";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  readPersistedDeliveryRestoreAck,
  writePersistedDeliveryRestoreAck,
} from "@/lib/chats/delivery-restore-ack-persistence";
import { deliveryRestoreAckKey, persistKey } from "@/lib/persist";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const EPIC_ID = "epic-delivery-lifecycle";
const CHAT_ID = "chat-delivery-lifecycle";
const OWNER_ID = "owner-delivery-lifecycle";
const HOST_ID = "host-delivery-lifecycle";
const ACK_SCOPE = {
  accountId: OWNER_ID,
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
};

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  const sent: ChatSubscribeClientFrame[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    sent,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function emitSnapshot(
  callbacks: ChatStreamCallbacks,
  options: {
    readonly messageDelivery?: ChatMessageDeliveryV142 | null;
    readonly role?: "owner" | "viewer";
    readonly canAct?: boolean;
  },
): void {
  callbacks.onConnectionStatus("open", null, null, null);
  const chat: Chat = {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
    title: "Chat",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: [],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat,
      access: {
        role: options.role ?? "owner",
        ownerUserId: OWNER_ID,
        canAct: options.canAct ?? true,
      },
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
      messageDelivery: options.messageDelivery ?? null,
    },
  });
}

function emitMessageDeliveryChanged(
  callbacks: ChatStreamCallbacks,
  value: ChatMessageDeliveryV142 | null,
): void {
  callbacks.onMessageDeliveryChanged({
    kind: "messageDeliveryChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    delivery: value,
  });
}

function pendingDelivery(
  messageId: string,
  revision: number,
  phase: "pending" | "preparing",
): ChatMessageDeliveryV142 {
  return { messageId, revision, state: { phase }, worktreeIntent: null };
}

function withdrawnDelivery(
  messageId: string,
  revision: number,
  options: {
    readonly restore: JsonContent | null;
    readonly restoreClaimed: boolean;
  },
): ChatMessageDeliveryV142 {
  return {
    messageId,
    revision,
    state: {
      phase: "withdrawn",
      code: "MESSAGE_START_INTERRUPTED",
      reason: "The opening message was not sent. Retry when ready.",
      missingHashes: [],
      restore: options.restore === null ? null : { content: options.restore },
      restoreClaimed: options.restoreClaimed,
    },
    worktreeIntent: null,
  };
}

function rejectSend(
  callbacks: ChatStreamCallbacks,
  clientActionId: string,
): void {
  callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId,
    action: "send",
    status: "rejected",
    reason: "Rejected",
    code: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function acceptAction(
  callbacks: ChatStreamCallbacks,
  clientActionId: string,
): void {
  callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId,
    action: "messageDeliveryRestored",
    status: "accepted",
    reason: null,
    code: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function rejectAction(
  callbacks: ChatStreamCallbacks,
  clientActionId: string,
): void {
  callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId,
    action: "messageDeliveryRestored",
    status: "rejected",
    reason: "Rejected",
    code: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function sendPrompt(harness: Harness): {
  readonly clientActionId: string;
  readonly messageId: string;
} {
  const action = harness.handle.store.getState().sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
  expect(action).not.toBeNull();
  if (action === null) throw new Error("sendMessage was refused");
  return action;
}

let harness: Harness | null = null;

function settledChatBytes(): number {
  const plane = getProcessMemoryRuntime()
    .accountant.snapshot()
    .planes.find((item) => item.planeId === BUDGET_PLANE_IDS.chatWindows);
  if (plane === undefined) throw new Error("missing chat memory plane");
  return plane.settledBytes;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  harness?.handle.dispose();
  harness = null;
  window.localStorage.clear();
});

function queuedMessageIds(state: ChatSessionState): string[] {
  return state.queue.items.flatMap((item) =>
    item.kind === "prompt" ? [item.messageId] : [],
  );
}

/** What a restoring window does: read the prompt, then settle it as restored here. */
function takeRestoration(
  handle: ChatSessionStoreHandle,
): MessageDeliveryRestoration | null {
  const state = handle.store.getState();
  const restoration = state.peekMessageDeliveryRestoration();
  if (restoration !== null)
    state.settleMessageDeliveryRestoration(restoration, true);
  return restoration;
}

describe("chat-session-store messageDelivery: synchronous drop", () => {
  it.each(["first snapshot", "change event"])(
    "releases a picture withdrawn in the %s before any viewer mounts",
    async (arrival) => {
      harness = createHarness();
      const callbacks = harness.callbacks();
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
      const hash = await sha256Hex(bytes);
      const content = {
        type: "imageAttachment",
        attrs: { id: "picture", b64content: bytesToBase64(bytes) },
      };
      const opening = { clientActionId: "create", messageId: "opening" };
      rememberSentPictures(ACK_SCOPE, opening, content, undefined);
      const delivery = withdrawnDelivery(opening.messageId, 1, {
        restore: content,
        restoreClaimed: false,
      });
      if (arrival === "first snapshot")
        emitSnapshot(callbacks, { messageDelivery: delivery });
      else {
        emitSnapshot(callbacks, {});
        emitMessageDeliveryChanged(callbacks, delivery);
      }
      expect(harness.handle.store.getState().messageDelivery?.state.phase).toBe(
        "withdrawn",
      );
      const source = withSentPictures({
        scopeKey: chatPictureScope(ACK_SCOPE),
        fetch: () => Promise.reject(new Error("missing")),
      });
      await expect(
        source.fetch(hash, new AbortController().signal),
      ).rejects.toThrow("missing");
    },
  );

  it("onMessageDeliveryChanged drops every local copy of the withdrawn message in the SAME update, leaving another message's copies untouched", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});
    const first = sendPrompt(harness);
    const second = sendPrompt(harness);

    const before = harness.handle.store.getState();
    expect(before.pendingActions[first.clientActionId]).toBeDefined();
    expect(before.pendingActions[second.clientActionId]).toBeDefined();
    expect(
      before.pendingUserMessages.some((m) => m.messageId === first.messageId),
    ).toBe(true);
    // The second send meets the first's turn in custody, so it docks: its
    // local copy is an optimistic queue row, not a transcript echo.
    expect(
      before.pendingUserMessages.some((m) => m.messageId === second.messageId),
    ).toBe(false);
    expect(queuedMessageIds(before)).toEqual([second.messageId]);

    emitMessageDeliveryChanged(
      callbacks,
      withdrawnDelivery(first.messageId, 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    );

    const after = harness.handle.store.getState();
    expect(after.messageDelivery?.messageId).toBe(first.messageId);
    expect(after.pendingActions[first.clientActionId]).toBeUndefined();
    expect(after.pendingActions[second.clientActionId]).toBeDefined();
    expect(
      after.pendingUserMessages.some((m) => m.messageId === first.messageId),
    ).toBe(false);
    expect(
      after.pendingUserMessages.some((m) => m.messageId === second.messageId),
    ).toBe(false);
    expect(queuedMessageIds(after)).toEqual([second.messageId]);
  });

  it("an ordinary onSnapshot fold drops every local copy of the withdrawn message it seats, in that same fold", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});
    const sent = sendPrompt(harness);
    expect(
      harness.handle.store
        .getState()
        .pendingUserMessages.some((m) => m.messageId === sent.messageId),
    ).toBe(true);

    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery(sent.messageId, 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });

    const after = harness.handle.store.getState();
    expect(after.messageDelivery?.messageId).toBe(sent.messageId);
    expect(after.pendingActions).toEqual({});
    expect(
      after.pendingUserMessages.some((m) => m.messageId === sent.messageId),
    ).toBe(false);
  });

  it("keeps every slice's object identity when the changed delivery names no message this store holds", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});
    sendPrompt(harness);

    const before = harness.handle.store.getState();
    emitMessageDeliveryChanged(
      callbacks,
      pendingDelivery("message-unrelated", 1, "pending"),
    );
    const after = harness.handle.store.getState();

    expect(after.pendingActions).toBe(before.pendingActions);
    expect(after.acceptedActions).toBe(before.acceptedActions);
    expect(after.pendingUserMessages).toBe(before.pendingUserMessages);
    expect(after.queue).toBe(before.queue);
    expect(after.hashOnlyRecoveries).toBe(before.hashOnlyRecoveries);
    expect(after.failedSendRestoration).toBe(before.failedSendRestoration);
  });
});

describe("chat-session-store messageDelivery: recovery suppressed (store level)", () => {
  it("takeSetupFailedRestoration(M) returns null and leaves the record untouched while the delivery view names M - the identical record IS restorable without the gate", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});

    // Positive control first: with no delivery view, the exact same shape of
    // record restores normally - this is what proves the gated assertions
    // below would fail without the gate.
    const control = sendPrompt(harness);
    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(control.messageId),
    ).toEqual(CONTENT);

    const gated = sendPrompt(harness);
    emitMessageDeliveryChanged(
      callbacks,
      pendingDelivery(gated.messageId, 1, "pending"),
    );

    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(gated.messageId),
    ).toBeNull();
    // Untouched, not consumed: the pending action's restore slot still holds
    // its content, ready for the view to hand it back itself.
    expect(
      harness.handle.store.getState().pendingActions[gated.clientActionId]
        ?.restore,
    ).not.toBeNull();
  });

  it("a rejected send of M produces no restoration, no notice and no last-copy prompt while the delivery view names M - the identical rejection WOULD produce a restoration without the gate", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});

    // Positive control: the identical rejected send with no delivery view.
    const control = sendPrompt(harness);
    rejectSend(callbacks, control.clientActionId);
    const controlState = harness.handle.store.getState();
    expect(controlState.failedSendRestoration).not.toBeNull();
    expect(controlState.failedSendRestoration?.clientActionId).toBe(
      control.clientActionId,
    );

    const gated = sendPrompt(harness);
    emitMessageDeliveryChanged(
      callbacks,
      pendingDelivery(gated.messageId, 1, "pending"),
    );
    rejectSend(callbacks, gated.clientActionId);

    const state = harness.handle.store.getState();
    // The control already holds the single failedSendRestoration slot, so the
    // gate is proven by NOTHING changing about it - the rejected send above
    // neither displaces it nor adds a notice/last-copy entry of its own.
    expect(state.failedSendRestoration).toBe(
      controlState.failedSendRestoration,
    );
    expect(state.errorNotices).toEqual(controlState.errorNotices);
    expect(state.lastCopyPrompts).toEqual(controlState.lastCopyPrompts);
  });
});

describe("chat-session-store messageDelivery: take gates", () => {
  it("charges watched and handled delivery IDs after the current view clears", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});
    const baseline = settledChatBytes();

    for (let index = 0; index < 32; index += 1) {
      const messageId = `delivery-ledger-${index}`;
      emitMessageDeliveryChanged(
        callbacks,
        pendingDelivery(messageId, 1, "pending"),
      );
      emitMessageDeliveryChanged(
        callbacks,
        withdrawnDelivery(messageId, 2, {
          restore: null,
          restoreClaimed: false,
        }),
      );
      expect(takeRestoration(harness.handle)).toBeNull();
      emitMessageDeliveryChanged(callbacks, null);
    }

    expect(harness.handle.store.getState().messageDelivery).toBeNull();
    expect(settledChatBytes()).toBeGreaterThan(baseline + 1_000);
  });

  it("returns null for a null view, and for an unresolved (pending/preparing) one", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});
    expect(takeRestoration(harness.handle)).toBeNull();

    emitMessageDeliveryChanged(
      callbacks,
      pendingDelivery("message-1", 1, "pending"),
    );
    expect(takeRestoration(harness.handle)).toBeNull();

    emitMessageDeliveryChanged(
      callbacks,
      pendingDelivery("message-1", 2, "preparing"),
    );
    expect(takeRestoration(harness.handle)).toBeNull();
  });

  it("a viewer's take returns null WITHOUT marking the message handled - it restores once access becomes owner", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      role: "viewer",
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    expect(takeRestoration(harness.handle)).toBeNull();

    emitSnapshot(callbacks, {
      role: "owner",
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    expect(takeRestoration(harness.handle)).toEqual({
      messageId: "message-1",
      revision: 1,
      content: CONTENT,
    });
  });

  it("restore === null returns null and PERMANENTLY marks the message handled, even once a later revision would otherwise restore", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: null,
        restoreClaimed: false,
      }),
    });
    expect(takeRestoration(harness.handle)).toBeNull();

    // Same message, a later revision that now DOES carry restore content -
    // still null, because "handled" is permanent for this message id.
    emitMessageDeliveryChanged(
      callbacks,
      withdrawnDelivery("message-1", 2, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    );
    expect(takeRestoration(harness.handle)).toBeNull();
  });

  it("claimed-and-not-watched returns null WITHOUT marking handled - it restores once the claim clears", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    // This store's very first sighting of "message-1" is already withdrawn
    // and claimed - it never watched a pending/preparing phase for it, so
    // some other window already claimed the prompt.
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: true,
      }),
    });
    expect(takeRestoration(harness.handle)).toBeNull();

    // Not marked handled: the SAME message, once no longer claimed (the other
    // window's claim lapsed), still restores here.
    emitMessageDeliveryChanged(
      callbacks,
      withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    );
    expect(takeRestoration(harness.handle)).toEqual({
      messageId: "message-1",
      revision: 1,
      content: CONTENT,
    });
  });

  it("claimed-and-watched restores - a claim made after this store watched the message live does not block it", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {});
    // This store DID watch the message live, while it was still pending.
    emitMessageDeliveryChanged(
      callbacks,
      pendingDelivery("message-1", 1, "pending"),
    );
    emitMessageDeliveryChanged(
      callbacks,
      withdrawnDelivery("message-1", 2, {
        restore: CONTENT,
        restoreClaimed: true,
      }),
    );
    expect(takeRestoration(harness.handle)).toEqual({
      messageId: "message-1",
      revision: 2,
      content: CONTENT,
    });
  });

  it("unclaimed-and-not-watched restores - reopening a chat after a withdrawal must not require having watched it live", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    expect(takeRestoration(harness.handle)).toEqual({
      messageId: "message-1",
      revision: 1,
      content: CONTENT,
    });
  });

  it("a second take of the same message returns null", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    expect(takeRestoration(harness.handle)).not.toBeNull();
    expect(takeRestoration(harness.handle)).toBeNull();
  });

  it("a successful take appends a notice carrying the host's own reason", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    takeRestoration(harness.handle);

    const notices = harness.handle.store.getState().errorNotices;
    expect(notices).toHaveLength(1);
    expect(notices[0]?.code).toBe(SEND_RESTORED_NOTICE_CODE);
    expect(notices[0]?.message).toBe(
      "The opening message was not sent. Retry when ready.",
    );
  });

  it("a peek consumes nothing: it can be read again, adds no notice and marks nothing handled", () => {
    harness = createHarness();
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    const state = harness.handle.store.getState();

    const first = state.peekMessageDeliveryRestoration();
    const second = state.peekMessageDeliveryRestoration();

    expect(first).toEqual({
      messageId: "message-1",
      revision: 1,
      content: CONTENT,
    });
    expect(second).toEqual(first);
    expect(harness.handle.store.getState().errorNotices).toEqual([]);
  });

  it("settling as not restored here marks the message handled without a notice", () => {
    harness = createHarness();
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    const state = harness.handle.store.getState();
    const restoration = state.peekMessageDeliveryRestoration();
    if (restoration === null) throw new Error("expected a restoration");

    state.settleMessageDeliveryRestoration(restoration, false);

    expect(harness.handle.store.getState().errorNotices).toEqual([]);
    expect(
      harness.handle.store.getState().peekMessageDeliveryRestoration(),
    ).toBeNull();
  });

  it("take-time read: a marker another window persisted for this message makes the take return null (coordinator addendum)", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    // Simulates another window/tab on this device already restoring this
    // exact message and persisting its own marker, read live at take-time
    // rather than only at store construction.
    writePersistedDeliveryRestoreAck(ACK_SCOPE, {
      messageId: "message-1",
      expectedRevision: 1,
    });

    expect(takeRestoration(harness.handle)).toBeNull();
  });
});

describe("chat-session-store messageDelivery: acknowledgement marker", () => {
  it("a marker kept under the key that named no account or host neither suppresses the withdrawal nor is read as this owner's", () => {
    const legacyKey = `${persistKey("delivery-restore-ack-by-task")}:${EPIC_ID}:${CHAT_ID}`;
    const legacyBytes = JSON.stringify({
      messageId: "message-1",
      expectedRevision: 1,
    });
    window.localStorage.setItem(legacyKey, legacyBytes);
    harness = createHarness();
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });

    expect(harness.sent).toHaveLength(0);
    expect(
      harness.handle.store.getState().peekMessageDeliveryRestoration(),
    ).toEqual({ messageId: "message-1", revision: 1, content: CONTENT });
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toBeNull();
    expect(window.localStorage.getItem(legacyKey)).toBe(legacyBytes);
  });

  it.each([
    { label: "account", other: { ...ACK_SCOPE, accountId: "another-account" } },
    { label: "host", other: { ...ACK_SCOPE, hostId: "another-host" } },
  ])(
    "a marker another $label persisted for the same task and chat neither suppresses this owner's restoration nor is acknowledged or cleared by it",
    ({ other }) => {
      const foreign = { messageId: "message-1", expectedRevision: 1 };
      writePersistedDeliveryRestoreAck(other, foreign);
      harness = createHarness();
      emitSnapshot(harness.callbacks(), {
        messageDelivery: withdrawnDelivery("message-1", 1, {
          restore: CONTENT,
          restoreClaimed: false,
        }),
      });

      const restoration = takeRestoration(harness.handle);
      expect(restoration).toEqual({
        messageId: "message-1",
        revision: 1,
        content: CONTENT,
      });
      harness.handle.store.getState().messageDeliveryRestored({
        messageId: "message-1",
        expectedRevision: 1,
      });

      expect(harness.sent.map((frame) => frame.kind)).toEqual([
        "messageDeliveryRestored",
      ]);
      expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toEqual(foreign);
      expect(readPersistedDeliveryRestoreAck(other)).toEqual(foreign);
    },
  );

  it("messageDeliveryRestored writes the persisted key with the right value", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 3, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    const restoration = takeRestoration(harness.handle);
    expect(restoration).not.toBeNull();
    if (restoration === null) throw new Error("expected a restoration");

    harness.handle.store.getState().messageDeliveryRestored({
      messageId: restoration.messageId,
      expectedRevision: restoration.revision,
    });

    expect(
      JSON.parse(
        window.localStorage.getItem(deliveryRestoreAckKey(ACK_SCOPE)) ?? "null",
      ),
    ).toEqual({ messageId: "message-1", expectedRevision: 3 });
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toEqual({
      messageId: "message-1",
      expectedRevision: 3,
    });
  });

  it("holds the acknowledgement (no frame) while the view is null, and sends it once an authoritative snapshot corroborates it - with the persisted expectedRevision", () => {
    harness = createHarness();
    // Called before any snapshot: state.messageDelivery is still null, so the
    // frame stays held even though the marker itself is set and persisted.
    // This is also the RELOAD shape (coordinator addendum #2): a marker this
    // device already owes, read back before the first snapshot lands.
    harness.handle.store.getState().messageDeliveryRestored({
      messageId: "message-1",
      expectedRevision: 5,
    });
    expect(harness.sent).toHaveLength(0);
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toEqual({
      messageId: "message-1",
      expectedRevision: 5,
    });

    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 5, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });

    expect(harness.sent).toHaveLength(1);
    const frame = harness.sent[0];
    if (frame.kind !== "messageDeliveryRestored") {
      throw new Error(
        `expected a messageDeliveryRestored frame, got ${frame.kind}`,
      );
    }
    expect(frame.messageId).toBe("message-1");
    expect(frame.expectedRevision).toBe(5);
  });

  it("an ACCEPTED ack of the acknowledgement clears the marker and the persisted key", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    const restoration = takeRestoration(harness.handle);
    if (restoration === null) throw new Error("expected a restoration");
    harness.handle.store.getState().messageDeliveryRestored({
      messageId: restoration.messageId,
      expectedRevision: restoration.revision,
    });
    const clientActionId = harness.sent.at(-1);
    if (clientActionId?.kind !== "messageDeliveryRestored") {
      throw new Error("expected the acknowledgement frame to have gone out");
    }

    acceptAction(callbacks, clientActionId.clientActionId);

    expect(
      harness.handle.store.getState().unacknowledgedDeliveryRestore,
    ).toBeNull();
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toBeNull();
  });

  it("a REJECTED ack of the acknowledgement ALSO clears the marker and the persisted key - the host never refuses one", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    const restoration = takeRestoration(harness.handle);
    if (restoration === null) throw new Error("expected a restoration");
    harness.handle.store.getState().messageDeliveryRestored({
      messageId: restoration.messageId,
      expectedRevision: restoration.revision,
    });
    const clientActionId = harness.sent.at(-1);
    if (clientActionId?.kind !== "messageDeliveryRestored") {
      throw new Error("expected the acknowledgement frame to have gone out");
    }

    rejectAction(callbacks, clientActionId.clientActionId);

    expect(
      harness.handle.store.getState().unacknowledgedDeliveryRestore,
    ).toBeNull();
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toBeNull();
  });

  it("a view that has moved on to another message clears the marker WITHOUT sending", () => {
    harness = createHarness();
    // No prior snapshot: messageDeliveryRestored holds (does not send) here,
    // isolating the flush this test is actually about to the snapshot below.
    harness.handle.store.getState().messageDeliveryRestored({
      messageId: "message-1",
      expectedRevision: 1,
    });

    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: pendingDelivery("message-2", 1, "pending"),
    });

    expect(harness.sent).toHaveLength(0);
    expect(
      harness.handle.store.getState().unacknowledgedDeliveryRestore,
    ).toBeNull();
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toBeNull();
  });

  it("a view the host has already claimed clears the marker WITHOUT sending", () => {
    harness = createHarness();
    harness.handle.store.getState().messageDeliveryRestored({
      messageId: "message-1",
      expectedRevision: 1,
    });

    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: true,
      }),
    });

    expect(harness.sent).toHaveLength(0);
    expect(
      harness.handle.store.getState().unacknowledgedDeliveryRestore,
    ).toBeNull();
    expect(readPersistedDeliveryRestoreAck(ACK_SCOPE)).toBeNull();
  });

  it("resends with a NEW clientActionId once the earlier one is no longer pending, as a reconnect sweep would leave it", () => {
    harness = createHarness();
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });
    const restoration = takeRestoration(harness.handle);
    if (restoration === null) throw new Error("expected a restoration");
    harness.handle.store.getState().messageDeliveryRestored({
      messageId: restoration.messageId,
      expectedRevision: restoration.revision,
    });
    expect(harness.sent).toHaveLength(1);
    const firstFrame = harness.sent[0];
    if (firstFrame.kind !== "messageDeliveryRestored") {
      throw new Error("expected the first acknowledgement frame");
    }

    // A reconnect swept the in-flight action without ever acking it - the
    // marker still names the same message/revision, but its clientActionId no
    // longer exists in pendingActions.
    harness.handle.store.setState((state) => ({
      pendingActions: Object.fromEntries(
        Object.entries(state.pendingActions).filter(
          ([id]) => id !== firstFrame.clientActionId,
        ),
      ),
    }));

    // The next authoritative snapshot (the reconnect) re-corroborates the
    // still-unclaimed withdrawal and flushes again.
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, {
        restore: CONTENT,
        restoreClaimed: false,
      }),
    });

    expect(harness.sent).toHaveLength(2);
    const secondFrame = harness.sent[1];
    if (secondFrame.kind !== "messageDeliveryRestored") {
      throw new Error("expected a second acknowledgement frame");
    }
    expect(secondFrame.clientActionId).not.toBe(firstFrame.clientActionId);
    expect(secondFrame.messageId).toBe("message-1");
    expect(secondFrame.expectedRevision).toBe(1);
  });
});
