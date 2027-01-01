import {
  atlas,
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeBinding,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  QUEUE_EDIT_WORKSPACE_UNCONFIRMED_NOTICE_CODE,
  SEND_NOT_RECORDED_NOTICE_CODE,
  SEND_RESTORED_NOTICE_CODE,
} from "@/stores/chats/chat-queue-reconciler";
import {
  QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
  noticeIsHeldUntilDelivered,
  QUEUE_EDIT_SAVED_AFTER_RETURN_NOTICE_CODE,
} from "@/stores/chats/chat-queue-reconciler";
import {
  MAX_ERROR_NOTICE_RECORDS,
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  hasUnconfirmedQueueEdit,
  queueItemsInFlight,
} from "@/stores/chats/queue-edit-custody";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  openQueueEditStaging,
  queueEditStagingKey,
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  isDraftBlobConfirmed,
  putDraftBlobs,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  ChatSessionRegistry,
  chatCapHasActiveWork,
} from "@/stores/chats/session-registry";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { HANDOFF_IMAGE_RESOLUTION_TIMEOUT_MS } from "@/lib/drafts/unrecorded-prompt-handoff";
import {
  draftPlainText,
  handedOffDrafts,
  resetHandedOffDrafts,
} from "@/stores/chats/__tests__/handoff-draft-observer";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * traycerai/traycer#2418. A queue edit goes out as TWO independent frames and
 * the composer clears the moment both are dispatched. These cases drive the
 * host's answers (and the connection's death) through the real stream
 * callbacks and read the store, so what is proven is the custody the store
 * keeps, not a helper called in isolation.
 */

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  getImageBytes: (hash: string) =>
    Promise.resolve(
      hash === "d".repeat(64) ? new Uint8Array([1, 2, 3, 4]) : undefined,
    ),
  startImageRestore: () => ({
    putAtHash: () => Promise.resolve(true),
    end: () => undefined,
  }),
  ensureMeasuredImageSizes: () => Promise.resolve(),
}));

const EPIC_ID = "epic-queue-edit";
const CHAT_ID = "chat-queue-edit";
const OWNER_ID = "owner-queue-edit";
const HOST_ID = "host-a";
const QUEUE_ITEM_ID = "queue-item-1";
const MESSAGE_ID = "queued-message-1";
const REMOVED_PROFILE_REASON =
  "That profile no longer exists. Choose a profile.";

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

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const ANNOTATION: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "annotation-1",
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.test",
  pageUrl: "https://example.test/page",
  pageTitle: "Example",
  source: {
    kind: "browser",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.test",
    pageUrl: "https://example.test/page",
    pageTitle: "Example",
  },
  capturedAt: 1,
  comment: "this button",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "crop.png",
  imageHash: "c".repeat(64),
  droppedElementCount: 0,
};

const OTHER_SETTINGS: ChatRunSettings = { ...SETTINGS, model: "gpt-5-mini" };

const ORIGINAL = textDoc("original queued text");
const EDITED = textDoc("the corrected text");

function queuedRow(content: JsonContent): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: QUEUE_ITEM_ID,
    messageId: MESSAGE_ID,
    message: { kind: "user", content, browserAnnotations: [] },
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  callbacks(): ChatStreamCallbacks;
}

/**
 * `queuedWorktreeIntentSupported` is what the stream client answers to
 * `queuedWorktreeIntentProtocolSupported()`; `null` is a client that does not
 * have the probe at all.
 */
function createHarness(queuedWorktreeIntentSupported: boolean | null): Harness {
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
        ...(queuedWorktreeIntentSupported === null
          ? {}
          : {
              queuedWorktreeIntentProtocolSupported: () =>
                queuedWorktreeIntentSupported,
            }),
        draftBlobBridgeSupported: () => true,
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
  harness: Harness,
  items: ReadonlyArray<ChatQueuedPromptItem>,
): void {
  emitSnapshotBoundTo(harness, items, null);
}

function emitSnapshotBoundTo(
  harness: Harness,
  items: ReadonlyArray<ChatQueuedPromptItem>,
  worktreeBinding: WorktreeBinding | null,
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
        messages: [],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [...items] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

/** Open the stream and seat a snapshot whose queue holds the ORIGINAL row. */
function openWithQueuedRow(): Harness {
  return openWithQueuedRowOnLine(null);
}

function openWithQueuedRowOnLine(
  queuedWorktreeIntentSupported: boolean | null,
): Harness {
  const harness = createHarness(queuedWorktreeIntentSupported);
  harness.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(harness, [queuedRow(ORIGINAL)]);
  return harness;
}

function reconnectWithItems(
  harness: Harness,
  items: ReadonlyArray<ChatQueuedPromptItem>,
): void {
  const callbacks = harness.callbacks();
  callbacks.onConnectionStatus("closed", null, null, null);
  callbacks.onConnectionStatus("open", null, null, null);
  emitSnapshot(harness, items);
}

interface EditFrames {
  readonly editActionId: string;
  readonly followUpActionId: string;
}

function submitEdit(
  harness: Harness,
  intent: "save" | "steer",
  settings: ChatRunSettings,
  browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>,
): EditFrames {
  const editActionId = harness.handle.store.getState().submitQueueEdit({
    queueItemId: QUEUE_ITEM_ID,
    editSessionId: EDIT_SESSION_ID,
    content: sendable(EDITED),
    restore: { content: EDITED, browserAnnotations },
    settings,
    intent,
    steerRestartConfirmed: false,
    steerInitiatorId: "tile-1",
  });
  if (editActionId === null) throw new Error("expected the edit to dispatch");
  const edit = harness.sent.at(-2);
  const followUp = harness.sent.at(-1);
  if (edit?.kind !== "queueEdit") throw new Error("expected a queueEdit frame");
  const expectedFollowUp =
    intent === "save" ? "queueSettingsUpdate" : "queueSteerNow";
  if (followUp?.kind !== expectedFollowUp) {
    throw new Error(`expected a ${expectedFollowUp} frame`);
  }
  expect(edit.clientActionId).toBe(editActionId);
  return {
    editActionId,
    followUpActionId: followUp.clientActionId,
  };
}

function ack(
  harness: Harness,
  input: {
    readonly clientActionId: string;
    readonly action:
      | "queueEdit"
      | "queueSettingsUpdate"
      | "queueSteerNow"
      | "queueAbortSteer"
      | "queueCancel"
      | "queueReorder";
    readonly status: "accepted" | "rejected";
  },
): void {
  const rejected = input.status === "rejected";
  ackWithCode(harness, {
    clientActionId: input.clientActionId,
    action: input.action,
    status: input.status,
    reason: rejected ? "The queued prompt is no longer pending." : null,
    code: rejected ? "QUEUE_ITEM_NOT_FOUND" : null,
  });
}

function ackWithCode(
  harness: Harness,
  input: {
    readonly clientActionId: string;
    readonly action:
      | "queueEdit"
      | "queueSettingsUpdate"
      | "queueSteerNow"
      | "queueAbortSteer"
      | "queueCancel"
      | "queueReorder";
    readonly status: "accepted" | "rejected";
    readonly reason: string | null;
    readonly code: string | null;
  },
): void {
  harness.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: input.clientActionId,
    action: input.action,
    status: input.status,
    reason: input.reason,
    code: input.code,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function sendFrameCount(harness: Harness): number {
  return harness.sent.filter((frame) => frame.kind === "send").length;
}

function rejectSendIntoRestorationSlot(harness: Harness): string {
  const content = textDoc("earlier send holds the restoration slot");
  const action = harness.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  if (action === null) throw new Error("expected the first send to dispatch");
  harness.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: action.clientActionId,
    action: "send",
    status: "rejected",
    reason: "The host refused this send.",
    code: "SEND_REFUSED",
    backgroundStopTaskIds: [],
    token: null,
  });
  return action.clientActionId;
}

async function expectHandedOffLastParagraph(
  marker: string,
  expected: string,
): Promise<void> {
  await vi.waitFor(
    () => {
      const draft = handedOffDrafts().find((entry) =>
        draftPlainText(entry.content).includes(marker),
      );
      expect(draft).toBeDefined();
      if (draft === undefined) throw new Error("expected the handed-off draft");
      expect(draft.content.content?.at(-1)?.content?.[0]?.text).toBe(expected);
    },
    { timeout: HANDOFF_IMAGE_RESOLUTION_TIMEOUT_MS * 2 + 2_000 },
  );
}

interface QueueEditHandoffCase {
  readonly code: "removed-by-person" | "RPC_ERROR";
  readonly reasonIsRemovedProfile: boolean;
  readonly expectedLastParagraph: string;
}

const QUEUE_EDIT_HANDBACK_CASES: ReadonlyArray<QueueEditHandoffCase> = [
  {
    code: "removed-by-person",
    reasonIsRemovedProfile: true,
    expectedLastParagraph:
      "Unsent — Was removed\nAn edit to a queued message was not saved. A browser annotation was not saved with it.",
  },
  {
    code: "RPC_ERROR",
    reasonIsRemovedProfile: false,
    expectedLastParagraph:
      "Unsent — An edit to a queued message was not saved (That profile no longer exists. Choose a profile). A browser annotation was not saved with it.",
  },
];

const QUEUE_EDIT_PARTIAL_CASES: ReadonlyArray<QueueEditHandoffCase> = [
  {
    code: "removed-by-person",
    reasonIsRemovedProfile: true,
    expectedLastParagraph:
      "Unsent — Was removed\nText saved; settings/steering were not applied. A browser annotation was not saved with it.",
  },
  {
    code: "RPC_ERROR",
    reasonIsRemovedProfile: false,
    expectedLastParagraph:
      "Unsent — Text saved; settings/steering were not applied (That profile no longer exists. Choose a profile). A browser annotation was not saved with it.",
  },
];

let harness: Harness | null = null;

beforeEach(() => {
  useWorktreeIntentStagingStore.getState().resetForTests();
  installFreshIndexedDb();
  resetHandedOffDrafts();
  // Drafts persist per account; the sign-in below would reload the last case's.
  window.localStorage.clear();
  // A blob confirmation is recorded and read PER ACCOUNT, and a null owner
  // confirms nothing: without an identity the `toBe(false)` below would read
  // "signed out" rather than "the refusal retracted the memo".
  useAuthStore.setState({
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
  });
  resetDraftBlobTransportForTests();
});

afterEach(() => {
  useAuthStore.setState({ contextMetadata: null });
  harness?.handle.dispose();
  harness = null;
  resetHandedOffDrafts();
  resetDraftBlobTransportForTests();
});

describe("a queued-prompt edit stays in custody until the host answers", () => {
  it.each([
    { reason: "That profile no longer exists. Choose a profile." },
    { reason: "" },
    { reason: null },
  ])(
    "puts Was removed above the returned-text sentence for reason $reason",
    ({ reason }) => {
      harness = openWithQueuedRow();
      const { editActionId } = submitEdit(harness, "save", SETTINGS, []);

      ackWithCode(harness, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
        reason,
        code: "removed-by-person",
      });

      expect(
        harness.handle.store.getState().failedSendRestoration?.reason,
      ).toBe(
        "Was removed\nYour edit to a queued message was not saved. The edited text is back in the composer as an unsent draft. Nothing was sent again.",
      );
    },
  );

  it("keeps the computer's parenthetical sentence for the displaced last-copy under another code", () => {
    harness = openWithQueuedRow();
    harness.handle.store.getState().sendMessage({
      content: sendable(textDoc("an earlier draft")),
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: {
        content: textDoc("an earlier draft"),
        browserAnnotations: [],
      },
    });
    const sendFrame = harness.sent.at(-1);
    if (sendFrame?.kind !== "send") throw new Error("expected a send frame");
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: sendFrame.clientActionId,
      action: "send",
      status: "rejected",
      reason: "The host refused the message.",
      code: "SEND_REFUSED",
      backgroundStopTaskIds: [],
      token: null,
    });
    const { editActionId } = submitEdit(harness, "save", SETTINGS, []);

    ackWithCode(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
      reason: "That profile no longer exists. Choose a profile.",
      code: "RPC_ERROR",
    });

    const state = harness.handle.store.getState();
    expect(state.lastCopyPrompts[editActionId]?.reason).toBe(
      "An edit to a queued message was not saved (That profile no longer exists. Choose a profile).",
    );
    expect(
      state.errorNotices.find(
        (notice) => notice.clientActionId === editActionId,
      )?.message,
    ).toBe(
      "An edit to a queued message was not saved (That profile no longer exists. Choose a profile), and another unsent message is already waiting in the composer.\n\nCopy the message below to resend it:\nthe corrected text",
    );
  });

  it("keeps the reason in parentheses for another code with the same message", () => {
    harness = openWithQueuedRow();
    const { editActionId } = submitEdit(harness, "save", SETTINGS, []);

    ackWithCode(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
      reason: "That profile no longer exists. Choose a profile.",
      code: "RPC_ERROR",
    });

    expect(harness.handle.store.getState().failedSendRestoration?.reason).toBe(
      "Your edit to a queued message was not saved (That profile no longer exists. Choose a profile). The edited text is back in the composer as an unsent draft. Nothing was sent again.",
    );
  });

  it.each([
    { reason: "That profile no longer exists. Choose a profile." },
    { reason: "" },
    { reason: null },
  ])(
    "puts Was removed above the displaced last-copy sentence for reason $reason",
    ({ reason }) => {
      harness = openWithQueuedRow();
      harness.handle.store.getState().sendMessage({
        content: sendable(textDoc("an earlier draft")),
        sender: { type: "user", userId: OWNER_ID },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: textDoc("an earlier draft"),
          browserAnnotations: [],
        },
      });
      const sendFrame = harness.sent.at(-1);
      if (sendFrame?.kind !== "send") throw new Error("expected a send frame");
      harness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        clientActionId: sendFrame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "The host refused the message.",
        code: "SEND_REFUSED",
        backgroundStopTaskIds: [],
        token: null,
      });
      const { editActionId } = submitEdit(harness, "save", SETTINGS, []);

      ackWithCode(harness, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
        reason,
        code: "removed-by-person",
      });

      const state = harness.handle.store.getState();
      expect(state.lastCopyPrompts[editActionId]?.reason).toBe(
        "Was removed\nAn edit to a queued message was not saved.",
      );
      expect(
        state.errorNotices.find(
          (notice) => notice.clientActionId === editActionId,
        )?.message,
      ).toBe(
        "Was removed\nAn edit to a queued message was not saved, and another unsent message is already waiting in the composer.\n\nCopy the message below to resend it:\nthe corrected text",
      );
    },
  );

  it("hands the EDITED text back, with no generic notice and no send, when the host refuses both frames (the #2418 sequence)", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      SETTINGS,
      [],
    );

    // Before ANY ack: both frames carry the row, and the edited text is held.
    const before = harness.handle.store.getState();
    expect(before.pendingActions[editActionId].queueItemId).toBe(QUEUE_ITEM_ID);
    expect(before.pendingActions[followUpActionId].queueItemId).toBe(
      QUEUE_ITEM_ID,
    );
    expect(before.queueEditRecords[editActionId]?.restore.content).toEqual(
      EDITED,
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
    });

    const after = harness.handle.store.getState();
    // CONTENT CONSERVATION: the corrected text is the unsent draft, not the
    // original and not nothing.
    expect(after.failedSendRestoration?.content).toEqual(EDITED);
    expect(after.failedSendRestoration?.content).not.toEqual(ORIGINAL);
    expect(after.failedSendRestoration?.messageId).toBeNull();
    // The refusal is narrated by the hand-back, not by two generic notices.
    expect(
      after.errorNotices.filter((n) => n.code === "QUEUE_ITEM_NOT_FOUND"),
    ).toEqual([]);
    expect(after.queueEditRecords).toEqual({});
    // NO DUPLICATE SEND: the only frames that ever left are the two queue
    // frames - nothing re-sent the original or the edit as a new message.
    expect(harness.sent.map((frame) => frame.kind)).toEqual([
      "queueEdit",
      "queueSettingsUpdate",
    ]);
    expect(sendFrameCount(harness)).toBe(0);
  });

  it("keeps the computer's parenthetical sentence in the partial notice under another code", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      SETTINGS,
      [ANNOTATION],
    );
    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    ackWithCode(harness, {
      clientActionId: followUpActionId,
      action: "queueSteerNow",
      status: "rejected",
      reason: "That profile no longer exists. Choose a profile.",
      code: "RPC_ERROR",
    });

    const stated = harness.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.clientActionId === followUpActionId,
      );
    expect(stated).toHaveLength(1);
    expect(stated[0].message).toBe(
      "Text saved; settings/steering were not applied (That profile no longer exists. Choose a profile).\n\nWhat you submitted is kept below to copy. It is already saved on the queued message, so do not send it again:\nthe corrected text",
    );
  });

  it("keeps the edited text as a last-copy prompt, and the slot's occupant, when the restoration slot is taken", () => {
    harness = openWithQueuedRow();
    // Occupy the slot with a refused send's restoration.
    harness.handle.store.getState().sendMessage({
      content: sendable(textDoc("an earlier draft")),
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: {
        content: textDoc("an earlier draft"),
        browserAnnotations: [],
      },
    });
    const sendFrame = harness.sent.at(-1);
    if (sendFrame?.kind !== "send") throw new Error("expected a send frame");
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: sendFrame.clientActionId,
      action: "send",
      status: "rejected",
      reason: "The host refused the message.",
      code: "SEND_REFUSED",
      backgroundStopTaskIds: [],
      token: null,
    });
    const occupant = harness.handle.store.getState().failedSendRestoration;
    expect(occupant?.content).toEqual(textDoc("an earlier draft"));

    const { editActionId } = submitEdit(harness, "save", SETTINGS, []);
    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration?.clientActionId).toBe(
      occupant?.clientActionId,
    );
    expect(state.failedSendRestoration?.content).toEqual(
      textDoc("an earlier draft"),
    );
    const lastCopy = state.lastCopyPrompts[editActionId];
    expect(lastCopy).toBeDefined();
    expect(lastCopy.content).toEqual(EDITED);
    const stated = state.errorNotices.filter(
      (notice) => notice.clientActionId === editActionId,
    );
    expect(stated).toHaveLength(1);
    expect(stated[0].code).toBe(SEND_NOT_RECORDED_NOTICE_CODE);
  });

  it.each(QUEUE_EDIT_HANDBACK_CASES)(
    "records the removed-profile flag and stashes the displaced edit under $code",
    async ({ code, reasonIsRemovedProfile, expectedLastParagraph }) => {
      harness = openWithQueuedRow();
      const occupantId = rejectSendIntoRestorationSlot(harness);
      const { editActionId } = submitEdit(harness, "save", SETTINGS, [
        ANNOTATION,
      ]);
      ackWithCode(harness, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
        reason: REMOVED_PROFILE_REASON,
        code,
      });

      const state = harness.handle.store.getState();
      expect(state.failedSendRestoration?.clientActionId).toBe(occupantId);
      const lastCopy = state.lastCopyPrompts[editActionId];
      expect(lastCopy.content).toEqual(EDITED);
      expect(lastCopy.browserAnnotations).toEqual([ANNOTATION]);
      expect(lastCopy.reasonIsRemovedProfile).toBe(reasonIsRemovedProfile);

      harness.handle.dispose();
      await expectHandedOffLastParagraph(
        "the corrected text",
        expectedLastParagraph,
      );
    },
  );

  it.each(QUEUE_EDIT_PARTIAL_CASES)(
    "records the removed-profile flag and stashes a partial edit under $code",
    async ({ code, reasonIsRemovedProfile, expectedLastParagraph }) => {
      harness = openWithQueuedRow();
      const { editActionId, followUpActionId } = submitEdit(
        harness,
        "steer",
        SETTINGS,
        [ANNOTATION],
      );
      ack(harness, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "accepted",
      });
      ackWithCode(harness, {
        clientActionId: followUpActionId,
        action: "queueSteerNow",
        status: "rejected",
        reason: REMOVED_PROFILE_REASON,
        code,
      });

      const lastCopy =
        harness.handle.store.getState().lastCopyPrompts[followUpActionId];
      expect(lastCopy.content).toEqual(EDITED);
      expect(lastCopy.browserAnnotations).toEqual([ANNOTATION]);
      expect(lastCopy.reasonIsRemovedProfile).toBe(reasonIsRemovedProfile);

      harness.handle.dispose();
      await expectHandedOffLastParagraph(
        "the corrected text",
        expectedLastParagraph,
      );
    },
  );

  it.each([
    { reason: "That profile no longer exists. Choose a profile." },
    { reason: "" },
    { reason: null },
  ])(
    "puts Was removed above the partial sentence for reason $reason",
    ({ reason }) => {
      harness = openWithQueuedRow();
      const { editActionId, followUpActionId } = submitEdit(
        harness,
        "steer",
        SETTINGS,
        [ANNOTATION],
      );

      ack(harness, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "accepted",
      });
      ackWithCode(harness, {
        clientActionId: followUpActionId,
        action: "queueSteerNow",
        status: "rejected",
        reason,
        code: "removed-by-person",
      });

      const state = harness.handle.store.getState();
      const kept = state.lastCopyPrompts[followUpActionId];
      expect(kept).toBeDefined();
      expect(kept.content).toEqual(EDITED);
      expect(kept.browserAnnotations).toEqual([ANNOTATION]);
      const stated = state.errorNotices.filter(
        (notice) => notice.clientActionId === followUpActionId,
      );
      expect(stated).toHaveLength(1);
      expect(stated[0].code).toBe(SEND_NOT_RECORDED_NOTICE_CODE);
      expect(stated[0].message).toBe(
        "Was removed\nText saved; settings/steering were not applied.\n\nWhat you submitted is kept below to copy. It is already saved on the queued message, so do not send it again:\nthe corrected text",
      );
      expect(state.failedSendRestoration).toBeNull();
      expect(state.queueEditRecords).toEqual({});
      expect(sendFrameCount(harness)).toBe(0);
    },
  );

  it("names what the submission asked for in the partial notice when the settings differed from the row's (finding 6, addendum)", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      OTHER_SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
    });

    const stated = harness.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.clientActionId === followUpActionId,
      );
    expect(stated).toHaveLength(1);
    expect(stated[0].message).toContain(
      "Text saved; settings/steering were not applied",
    );
    expect(stated[0].message).toContain("You asked for");
    expect(stated[0].message).toContain("gpt-5-mini");
  });

  it("does not claim a requested change when the submission's settings equal the row's (steer rejected)", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSteerNow",
      status: "rejected",
    });

    const stated = harness.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.clientActionId === followUpActionId,
      );
    // The partial really was stated (the path ran)...
    expect(stated).toHaveLength(1);
    expect(stated[0].message).toContain(
      "Text saved; settings/steering were not applied",
    );
    // ...and there was nothing to name.
    expect(stated[0].message).not.toContain("You asked for");
  });

  it("hands the edited text back as UNCONFIRMED after a reconnect whose snapshot row still holds the ORIGINAL, and retains the record (finding 2)", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      SETTINGS,
      [],
    );
    expect(Object.keys(harness.handle.store.getState().pendingActions)).toEqual(
      expect.arrayContaining([editActionId, followUpActionId]),
    );

    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(state.failedSendRestoration?.reason).toContain(
      "could not be confirmed after reconnecting",
    );
    // Retained, because a row still showing the old text is no proof the host
    // is not about to install the edit.
    const kept = state.queueEditRecords[editActionId];
    expect(kept?.edit).toBe("unconfirmed");
    expect(kept?.contentReturned).toBe(true);
    // The sweep did run: the ids the record named are gone from pending.
    expect(state.pendingActions[editActionId]).toBeUndefined();
    expect(state.pendingActions[followUpActionId]).toBeUndefined();
    expect(sendFrameCount(harness)).toBe(0);
  });

  it("tells the user ONCE that an unconfirmed edit was saved after all, drops the record, and does not award the slot again (finding 2)", () => {
    harness = openWithQueuedRow();
    const { followUpActionId } = submitEdit(harness, "save", SETTINGS, []);
    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);
    const slotBefore = harness.handle.store.getState().failedSendRestoration;
    expect(slotBefore?.content).toEqual(EDITED);

    // The host finishes the handler it had started: the row now holds the edit.
    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: { status: "idle", items: [queuedRow(EDITED)] },
    });

    const state = harness.handle.store.getState();
    const told = state.errorNotices.filter(
      (notice) => notice.code === QUEUE_EDIT_SAVED_AFTER_RETURN_NOTICE_CODE,
    );
    expect(told).toHaveLength(1);
    expect(told[0].clientActionId).toBe(followUpActionId);
    expect(state.queueEditRecords).toEqual({});
    expect(state.failedSendRestoration).toBe(slotBefore);
    expect(sendFrameCount(harness)).toBe(0);

    // A later, identical queue change has nothing left to say.
    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: { status: "idle", items: [queuedRow(EDITED)] },
    });
    expect(
      harness.handle.store
        .getState()
        .errorNotices.filter(
          (notice) => notice.code === QUEUE_EDIT_SAVED_AFTER_RETURN_NOTICE_CODE,
        ),
    ).toHaveLength(1);
  });

  it("hands nothing back after a reconnect whose snapshot row already holds the EDITED text", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      SETTINGS,
      [],
    );

    reconnectWithItems(harness, [queuedRow(EDITED)]);

    const state = harness.handle.store.getState();
    // The same sweep ran (positive) and accounted for the record...
    expect(state.pendingActions[editActionId]).toBeUndefined();
    expect(state.pendingActions[followUpActionId]).toBeUndefined();
    expect(state.queueEditRecords).toEqual({});
    // ...and the evidence said the edit landed, so no copy was returned.
    expect(state.failedSendRestoration).toBeNull();
    expect(sendFrameCount(harness)).toBe(0);
  });

  it("keeps the record and both pending frames when a SAME-connection snapshot lacks the row", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      SETTINGS,
      [],
    );

    emitSnapshot(harness, []);

    const state = harness.handle.store.getState();
    expect(state.queueEditRecords[editActionId]).toBeDefined();
    expect(state.pendingActions[editActionId]).toBeDefined();
    expect(state.pendingActions[followUpActionId]).toBeDefined();
    expect(state.failedSendRestoration).toBeNull();
    // The snapshot was really applied: the row is gone from the queue.
    expect(state.queue.items).toEqual([]);
  });

  it("marks a row in flight from the pending action and clears it on the ack, for steer, abort-steer and reorder", () => {
    harness = openWithQueuedRow();
    const store = harness.handle.store;

    const steerId = store
      .getState()
      .queueSteerNow(QUEUE_ITEM_ID, SETTINGS, false, {
        initiatorId: "tile-1",
        editSettings: null,
      });
    if (steerId === null) throw new Error("expected a steer frame");
    expect(store.getState().pendingActions[steerId].queueItemId).toBe(
      QUEUE_ITEM_ID,
    );
    expect(
      queueItemsInFlight(store.getState().pendingActions).get(QUEUE_ITEM_ID),
    ).toBe("requesting_steer");
    ack(harness, {
      clientActionId: steerId,
      action: "queueSteerNow",
      status: "accepted",
    });
    expect(
      queueItemsInFlight(store.getState().pendingActions).has(QUEUE_ITEM_ID),
    ).toBe(false);

    const abortId = store.getState().queueAbortSteer(QUEUE_ITEM_ID);
    if (abortId === null) throw new Error("expected an abort frame");
    expect(
      queueItemsInFlight(store.getState().pendingActions).get(QUEUE_ITEM_ID),
    ).toBe("cancelling");
    ack(harness, {
      clientActionId: abortId,
      action: "queueAbortSteer",
      status: "accepted",
    });
    expect(
      queueItemsInFlight(store.getState().pendingActions).has(QUEUE_ITEM_ID),
    ).toBe(false);

    const reorderId = store.getState().queueReorder(QUEUE_ITEM_ID, null);
    if (reorderId === null) throw new Error("expected a reorder frame");
    expect(
      queueItemsInFlight(store.getState().pendingActions).get(QUEUE_ITEM_ID),
    ).toBe("saving");
    ack(harness, {
      clientActionId: reorderId,
      action: "queueReorder",
      status: "accepted",
    });
    expect(
      queueItemsInFlight(store.getState().pendingActions).has(QUEUE_ITEM_ID),
    ).toBe(false);
  });

  it("returns null, dispatches no frame and records nothing for a row that is not in the queue", () => {
    harness = createHarness(null);
    harness.callbacks().onConnectionStatus("open", null, null, null);
    emitSnapshot(harness, []);
    const framesBefore = harness.sent.length;

    const result = harness.handle.store.getState().submitQueueEdit({
      queueItemId: "no-such-row",
      editSessionId: EDIT_SESSION_ID,
      content: sendable(EDITED),
      restore: { content: EDITED, browserAnnotations: [] },
      settings: SETTINGS,
      intent: "save",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-1",
    });

    expect(result).toBeNull();
    expect(harness.sent.length).toBe(framesBefore);
    expect(harness.handle.store.getState().queueEditRecords).toEqual({});
  });
});

function acceptQueuedMessage(harness: Harness, content: JsonContent): void {
  harness.callbacks().onMessageAccepted({
    kind: "messageAccepted",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    message: {
      role: "user",
      messageId: MESSAGE_ID,
      sender: { type: "user", userId: OWNER_ID },
      message: { kind: "user", content, browserAnnotations: [] },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
}

function emitQueue(
  harness: Harness,
  items: ReadonlyArray<ChatQueuedPromptItem>,
): void {
  harness.callbacks().onQueueChanged({
    kind: "queueChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    queue: { status: "idle", items: [...items] },
  });
}

function savedAfterReturnNotices(harness: Harness) {
  return harness.handle.store
    .getState()
    .errorNotices.filter(
      (notice) => notice.code === QUEUE_EDIT_SAVED_AFTER_RETURN_NOTICE_CODE,
    );
}

describe("a row that drains before its message arrives (legacy line)", () => {
  function reconnectedWithUnconfirmedEdit(): {
    readonly harness: Harness;
    readonly editActionId: string;
  } {
    const opened = openWithQueuedRow();
    const { editActionId } = submitEdit(opened, "save", SETTINGS, []);
    reconnectWithItems(opened, [queuedRow(ORIGINAL)]);
    const kept = opened.handle.store.getState().queueEditRecords[editActionId];
    expect(kept?.edit).toBe("unconfirmed");
    expect(kept?.contentReturned).toBe(true);
    return { harness: opened, editActionId };
  }

  it("keeps the record, says nothing and sends nothing when the row is removed with no message yet; the message then settles it as saved_after_return", () => {
    const started = reconnectedWithUnconfirmedEdit();
    harness = started.harness;
    const { editActionId } = started;
    const noticesBefore = harness.handle.store.getState().errorNotices;

    emitQueue(harness, []);

    // The queue change really landed (the row is gone)...
    expect(harness.handle.store.getState().queue.items).toEqual([]);
    // ...and absence was not read as an answer.
    const afterDrain = harness.handle.store.getState();
    expect(afterDrain.queueEditRecords[editActionId]?.edit).toBe("unconfirmed");
    expect(afterDrain.errorNotices).toEqual(noticesBefore);
    expect(sendFrameCount(harness)).toBe(0);

    acceptQueuedMessage(harness, EDITED);

    const told = savedAfterReturnNotices(harness);
    expect(told).toHaveLength(1);
    expect(harness.handle.store.getState().queueEditRecords).toEqual({});
    expect(sendFrameCount(harness)).toBe(0);
  });

  it("drops the record with no saved-after-return notice when the message that arrives holds the ORIGINAL", () => {
    const started = reconnectedWithUnconfirmedEdit();
    harness = started.harness;
    emitQueue(harness, []);
    expect(
      harness.handle.store.getState().queueEditRecords[started.editActionId],
    ).toBeDefined();

    acceptQueuedMessage(harness, ORIGINAL);

    expect(harness.handle.store.getState().queueEditRecords).toEqual({});
    expect(savedAfterReturnNotices(harness)).toHaveLength(0);
    expect(sendFrameCount(harness)).toBe(0);
  });
});

function hostNotice(harness: Harness, clientActionId: string): void {
  harness.callbacks().onErrorNotice({
    kind: "errorNotice",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    notice: {
      code: "QUEUE_ITEM_NOT_FOUND",
      message: "The queued prompt is no longer pending.",
      severity: "warning",
      clientActionId,
    },
  });
}

function genericNoticesFor(harness: Harness, clientActionId: string) {
  return harness.handle.store
    .getState()
    .errorNotices.filter(
      (notice) =>
        notice.code === "QUEUE_ITEM_NOT_FOUND" &&
        notice.clientActionId === clientActionId,
    );
}

describe("the host's own notice after a refused queue-edit frame", () => {
  it("is swallowed for both frames of the #2418 sequence, beside the hand-back", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });
    hostNotice(harness, editActionId);
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
    });
    hostNotice(harness, followUpActionId);

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(
      state.errorNotices.filter((n) => n.code === "QUEUE_ITEM_NOT_FOUND"),
    ).toEqual([]);
  });

  it("still appends the same notice for an action id that belongs to no queue-edit record", () => {
    harness = openWithQueuedRow();

    hostNotice(harness, "some-other-action");

    expect(genericNoticesFor(harness, "some-other-action")).toHaveLength(1);
  });

  it("swallows once per frame: a second host notice for the same edit action is appended", () => {
    harness = openWithQueuedRow();
    const { editActionId } = submitEdit(harness, "save", SETTINGS, []);
    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });
    hostNotice(harness, editActionId);
    expect(genericNoticesFor(harness, editActionId)).toHaveLength(0);

    hostNotice(harness, editActionId);

    expect(genericNoticesFor(harness, editActionId)).toHaveLength(1);
  });
});

describe("a text-only save whose settings frame is refused", () => {
  it("states nothing, keeps nothing and swallows the host's notice, because the submission asked for no settings", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      SETTINGS,
      [],
    );
    // The submission asked the row to change nothing.
    expect(
      harness.handle.store.getState().queueEditRecords[editActionId]
        ?.followUpIsNoOp,
    ).toBe(true);
    const before = harness.handle.store.getState();

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
    });
    hostNotice(harness, followUpActionId);

    const after = harness.handle.store.getState();
    expect(after.lastCopyPrompts).toEqual(before.lastCopyPrompts);
    expect(after.errorNotices).toEqual(before.errorNotices);
    expect(after.failedSendRestoration).toBeNull();
    expect(after.queueEditRecords).toEqual({});
    // The refusal really was applied: the follow-up is no longer pending.
    expect(after.pendingActions[followUpActionId]).toBeUndefined();
  });
});

describe("an edit refused while its follow-up is applied", () => {
  function followUpAloneNotices(target: Harness) {
    return target.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.code === QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
      );
  }

  it("states a steer that went ahead with the earlier text, and hands the edit back", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSteerNow",
      status: "accepted",
    });

    const state = harness.handle.store.getState();
    const told = followUpAloneNotices(harness);
    expect(told).toHaveLength(1);
    expect(told[0].clientActionId).toBe(followUpActionId);
    expect(told[0].message).toContain("steered");
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(state.queueEditRecords).toEqual({});
  });

  it("names the settings change a save still took", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      OTHER_SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "accepted",
    });

    const state = harness.handle.store.getState();
    const told = followUpAloneNotices(harness);
    expect(told).toHaveLength(1);
    expect(told[0].clientActionId).toBe(followUpActionId);
    expect(told[0].message).toContain("You asked for");
    expect(told[0].message).toContain("gpt-5-mini");
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(state.queueEditRecords).toEqual({});
  });

  it("holds the follow-up-alone notice in the ring until delivered", () => {
    expect(
      noticeIsHeldUntilDelivered({
        code: QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
        message: "m",
        severity: "warning",
        clientActionId: "a",
      }),
    ).toBe(true);
    // The control: an ordinary warning is not.
    expect(
      noticeIsHeldUntilDelivered({
        code: "APPROVAL_NOT_PENDING",
        message: "m",
        severity: "warning",
        clientActionId: "a",
      }),
    ).toBe(false);
  });
});

describe("an edit refused while its steer waits for the person to confirm ending the turn", () => {
  function refuseSteerUnconfirmed(target: Harness, clientActionId: string) {
    target.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId,
      action: "queueSteerNow",
      status: "rejected",
      reason: "Steering this message now would end the current turn.",
      code: "QUEUE_STEER_RESTART_UNCONFIRMED",
      backgroundStopTaskIds: [],
      token: null,
      steerRestartReasons: ["harness"],
    });
  }

  function followUpAloneNotices(target: Harness) {
    return target.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.code === QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
      );
  }

  // The steer has not happened: the confirm dialog holds it, and the person
  // may still cancel. Saying it "was still steered" would be false either way.
  it("does not say the steer went ahead when the text's refusal comes first", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });
    refuseSteerUnconfirmed(harness, followUpActionId);

    const state = harness.handle.store.getState();
    expect(followUpAloneNotices(harness)).toEqual([]);
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(state.queueEditRecords).toEqual({});
    expect(state.takeSteerRestartRefusal(followUpActionId, null)).toMatchObject(
      {
        queueItemId: QUEUE_ITEM_ID,
      },
    );
  });

  it("does not say the steer went ahead when the steer's refusal comes first", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      SETTINGS,
      [],
    );

    refuseSteerUnconfirmed(harness, followUpActionId);
    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });

    const state = harness.handle.store.getState();
    expect(followUpAloneNotices(harness)).toEqual([]);
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(state.queueEditRecords).toEqual({});
  });
});

describe("a saved edit whose steer waits for the person to confirm ending the turn", () => {
  it("holds the chat and the record until the dialog is answered, then releases both", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      OTHER_SETTINGS,
      [],
    );

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: followUpActionId,
      action: "queueSteerNow",
      status: "rejected",
      reason: "Steering this message now would end the current turn.",
      code: "QUEUE_STEER_RESTART_UNCONFIRMED",
      backgroundStopTaskIds: [],
      token: null,
      steerRestartReasons: ["settings"],
    });

    // The settings the person asked for ride on nothing the host has seen, so
    // the chat cannot be evicted while the dialog is open.
    expect(
      Object.keys(harness.handle.store.getState().queueEditRecords),
    ).not.toEqual([]);
    expect(chatCapHasActiveWork(harness.handle, null)).toBe(true);

    expect(
      harness.handle.store
        .getState()
        .takeSteerRestartRefusal(followUpActionId, null),
    ).toMatchObject({ queueItemId: QUEUE_ITEM_ID });

    expect(harness.handle.store.getState().queueEditRecords).toEqual({});
    expect(chatCapHasActiveWork(harness.handle, null)).toBe(false);
  });

  function refuseSteerForSettings(
    target: Harness,
    clientActionId: string,
  ): void {
    target.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId,
      action: "queueSteerNow",
      status: "rejected",
      reason: "Steering this message now would end the current turn.",
      code: "QUEUE_STEER_RESTART_UNCONFIRMED",
      backgroundStopTaskIds: [],
      token: null,
      steerRestartReasons: ["settings"],
    });
  }

  function noticesTellingTheSteerOrPartialOutcome(target: Harness) {
    return target.handle.store
      .getState()
      .errorNotices.filter(
        (notice) =>
          notice.code === QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE ||
          notice.message.includes("Text saved; settings/steering were not"),
      );
  }

  it("hands the edited text back when the text is refused after the dialog is answered", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      OTHER_SETTINGS,
      [],
    );

    refuseSteerForSettings(harness, followUpActionId);
    expect(
      harness.handle.store
        .getState()
        .takeSteerRestartRefusal(followUpActionId, null),
    ).toMatchObject({ queueItemId: QUEUE_ITEM_ID });

    // The text is still unaccounted for: the record and the chat's hold stay.
    expect(harness.handle.store.getState().queueEditRecords).not.toEqual({});
    expect(chatCapHasActiveWork(harness.handle, null)).toBe(true);

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration?.content).toEqual(EDITED);
    expect(state.queueEditRecords).toEqual({});
    // Cancelling the dialog must not read as "steered with the earlier text".
    expect(noticesTellingTheSteerOrPartialOutcome(harness)).toEqual([]);
  });

  it("releases the chat once the text is saved after the dialog is answered", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "steer",
      OTHER_SETTINGS,
      [],
    );

    refuseSteerForSettings(harness, followUpActionId);
    harness.handle.store
      .getState()
      .takeSteerRestartRefusal(followUpActionId, null);
    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });

    const state = harness.handle.store.getState();
    expect(state.queueEditRecords).toEqual({});
    expect(chatCapHasActiveWork(harness.handle, null)).toBe(false);
    expect(state.failedSendRestoration).toBeNull();
    expect(noticesTellingTheSteerOrPartialOutcome(harness)).toEqual([]);
  });

  const atlasSettings: ChatRunSettings = {
    ...SETTINGS,
    harnessId: "traycer",
    profileId: "traycer:team:team-a",
  };
  const birchSettings = { ...atlasSettings, profileId: "traycer:team:team-b" };
  function editingOnAtlas() {
    installPayers(HOST_ID, atlas);
    const live = openWithQueuedRow();
    harness = live;
    emitQueue(live, [
      {
        ...queuedRow(ORIGINAL),
        settings: atlasSettings,
        accountContext: atlas,
      },
    ]);
    const { chat } = live.handle.store.getState();
    if (!chat) throw new Error("missing chat");
    live.handle.store.setState({
      chat: { ...chat, settings: atlasSettings },
      currentComposerSettings: atlasSettings,
    });
    return live;
  }
  function moveToBirch(live: Harness) {
    const { chat } = live.handle.store.getState();
    if (!chat) throw new Error("missing chat");
    live.handle.store.setState({ chat: { ...chat, settings: birchSettings } });
  }

  it.each(["save", "steer"] as const)(
    "uses the new payer for %s of an edit opened on Atlas",
    (intent) => {
      const live = editingOnAtlas();
      moveToBirch(live);
      const { editActionId } = submitEdit(live, intent, atlasSettings, []);
      expect(live.sent.at(-1)).toMatchObject(
        intent === "save"
          ? { settings: birchSettings, accountContext: birch }
          : { newSettings: birchSettings },
      );
      expect(
        live.handle.store.getState().queueEditRecords[editActionId],
      ).toMatchObject({ settings: birchSettings, accountContext: birch });
    },
  );

  it("uses the new payer for Send now and for saving a declined steer", () => {
    const live = editingOnAtlas();
    const changed = { ...atlasSettings, model: "another-model" };
    const { editActionId, followUpActionId } = submitEdit(
      live,
      "steer",
      changed,
      [],
    );
    ack(live, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    refuseSteerForSettings(live, followUpActionId);
    moveToBirch(live);
    const state = live.handle.store.getState();
    const save = state.queueSettingsUpdate(QUEUE_ITEM_ID, changed);
    if (!save) throw new Error("expected save");
    state.takeSteerRestartRefusal(followUpActionId, {
      clientActionId: save,
      intent: "save",
    });
    const settings = { ...changed, profileId: birchSettings.profileId };
    expect(live.sent.at(-1)).toMatchObject({
      kind: "queueSettingsUpdate",
      settings,
      accountContext: birch,
    });
    ack(live, {
      clientActionId: save,
      action: "queueSettingsUpdate",
      status: "accepted",
    });
    state.queueSteerNow(QUEUE_ITEM_ID, changed, false, {
      initiatorId: "tile-1",
      editSettings: null,
    });
    expect(live.sent.at(-1)).toMatchObject({
      kind: "queueSteerNow",
      newSettings: settings,
    });
  });

  it("keeps the corrected text and asks who pays again after an account mismatch", () => {
    const live = editingOnAtlas();
    const refresh = vi.spyOn(live.handle.store.getState(), "wake");
    const { editActionId, followUpActionId } = submitEdit(
      live,
      "save",
      { ...atlasSettings, model: "another-model" },
      [],
    );
    ack(live, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    const reason = "The account on this chat changed";
    ackWithCode(live, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
      code: "TRAYCER_ACCOUNT_MISMATCH",
      reason,
    });
    const notice = live.handle.store
      .getState()
      .errorNotices.find((n) => n.clientActionId === followUpActionId);
    expect(notice?.message).toContain(reason);
    expect(notice?.message).toContain("the corrected text");
    expect(refresh).toHaveBeenCalledOnce();
  });

  /**
   * The dialog's answer is itself a frame: Cancel with other settings saves
   * them (`queueSettingsUpdate`), Restart sends the steer again confirmed. The
   * record follows that frame until its own ack or a reconnect sweep.
   */
  function refusedSteerWithTextAccepted(): EditFrames & {
    readonly live: Harness;
  } {
    const harnessInUse = openWithQueuedRow();
    harness = harnessInUse;
    const frames = submitEdit(harnessInUse, "steer", OTHER_SETTINGS, []);
    ack(harnessInUse, {
      clientActionId: frames.editActionId,
      action: "queueEdit",
      status: "accepted",
    });
    refuseSteerForSettings(harnessInUse, frames.followUpActionId);
    return { ...frames, live: harnessInUse };
  }

  function cancelDialogSavingSettings(
    target: Harness,
    refusedActionId: string,
  ): string {
    const saveId = target.handle.store
      .getState()
      .queueSettingsUpdate(QUEUE_ITEM_ID, OTHER_SETTINGS);
    if (saveId === null) throw new Error("expected a queueSettingsUpdate");
    target.handle.store.getState().takeSteerRestartRefusal(refusedActionId, {
      clientActionId: saveId,
      intent: "save",
    });
    return saveId;
  }

  function restartDialogSteering(
    target: Harness,
    refusedActionId: string,
  ): string {
    const steerId = target.handle.store
      .getState()
      .queueSteerNow(QUEUE_ITEM_ID, OTHER_SETTINGS, true, {
        initiatorId: "tile-1",
        editSettings: OTHER_SETTINGS,
      });
    if (steerId === null) throw new Error("expected a queueSteerNow");
    target.handle.store.getState().takeSteerRestartRefusal(refusedActionId, {
      clientActionId: steerId,
      intent: "steer",
    });
    return steerId;
  }

  function noticesFor(target: Harness, clientActionId: string) {
    return target.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.clientActionId === clientActionId,
      );
  }

  it("keeps the record on the settings save the Cancel sent, and says so when a reconnect sweeps it", () => {
    const { followUpActionId, live } = refusedSteerWithTextAccepted();
    const saveId = cancelDialogSavingSettings(live, followUpActionId);

    expect(live.handle.store.getState().queueEditRecords).not.toEqual({});
    expect(chatCapHasActiveWork(live.handle, null)).toBe(true);

    reconnectWithItems(live, [queuedRow(EDITED)]);

    const stated = noticesFor(live, saveId);
    expect(stated).toHaveLength(1);
    expect(stated[0].message).toContain(
      "Text saved; settings/steering were not confirmed after reconnecting",
    );
    expect(stated[0].message).toContain("You asked for");
    expect(live.handle.store.getState().queueEditRecords).toEqual({});
  });

  it("reports the settings save the Cancel sent as not applied when the host refuses it", () => {
    const { followUpActionId, live } = refusedSteerWithTextAccepted();
    const saveId = cancelDialogSavingSettings(live, followUpActionId);

    live.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: saveId,
      action: "queueSettingsUpdate",
      status: "rejected",
      reason: "Queue item not found.",
      code: "QUEUE_ITEM_NOT_FOUND",
      backgroundStopTaskIds: [],
      token: null,
    });

    const stated = noticesFor(live, saveId);
    expect(stated).toHaveLength(1);
    expect(stated[0].message).toContain(
      "Text saved; settings/steering were not applied (Queue item not found)",
    );
    expect(live.handle.store.getState().queueEditRecords).toEqual({});
  });

  it("releases the chat quietly when the settings save the Cancel sent is accepted", () => {
    const { followUpActionId, live } = refusedSteerWithTextAccepted();
    const saveId = cancelDialogSavingSettings(live, followUpActionId);

    ack(live, {
      clientActionId: saveId,
      action: "queueSettingsUpdate",
      status: "accepted",
    });

    const state = live.handle.store.getState();
    expect(state.queueEditRecords).toEqual({});
    expect(chatCapHasActiveWork(live.handle, null)).toBe(false);
    expect(noticesTellingTheSteerOrPartialOutcome(live)).toEqual([]);
    expect(state.failedSendRestoration).toBeNull();
  });

  it("keeps the record on the confirmed steer Restart sent, and says so when a reconnect sweeps it", () => {
    const { followUpActionId, live } = refusedSteerWithTextAccepted();
    const steerId = restartDialogSteering(live, followUpActionId);

    expect(live.handle.store.getState().queueEditRecords).not.toEqual({});
    expect(chatCapHasActiveWork(live.handle, null)).toBe(true);

    reconnectWithItems(live, [queuedRow(EDITED)]);

    const stated = noticesFor(live, steerId);
    expect(stated).toHaveLength(1);
    expect(stated[0].message).toContain(
      "Text saved; settings/steering were not confirmed after reconnecting",
    );
    expect(live.handle.store.getState().queueEditRecords).toEqual({});
  });

  it("asks again when the confirmed steer is refused on a turn change, and settles when that dialog is cancelled", () => {
    const { followUpActionId, live } = refusedSteerWithTextAccepted();
    const steerId = restartDialogSteering(live, followUpActionId);

    refuseSteerForSettings(live, steerId);

    const held = live.handle.store.getState();
    const record = Object.values(held.queueEditRecords)[0];
    expect(record).toMatchObject({
      followUp: "confirming",
      followUpActionId: steerId,
    });
    expect(
      held.steerRestartRefusals.filter(
        (refusal) => refusal.clientActionId === steerId,
      ),
    ).toHaveLength(1);

    live.handle.store.getState().takeSteerRestartRefusal(steerId, null);

    expect(live.handle.store.getState().queueEditRecords).toEqual({});
  });
});

describe("cancelling a row retires its returned queue-edit records", () => {
  function retainedAfterReconnect(): {
    readonly started: Harness;
    readonly editActionId: string;
    readonly cancelId: string;
  } {
    const started = openWithQueuedRow();
    const { editActionId } = submitEdit(started, "save", SETTINGS, []);
    reconnectWithItems(started, [queuedRow(ORIGINAL)]);
    const kept = started.handle.store.getState().queueEditRecords[editActionId];
    expect(kept?.contentReturned).toBe(true);
    expect(
      hasUnconfirmedQueueEdit(started.handle.store.getState().queueEditRecords),
    ).toBe(true);
    const cancelId = started.handle.store.getState().queueCancel(QUEUE_ITEM_ID);
    if (cancelId === null) throw new Error("expected a queueCancel frame");
    return { started, editActionId, cancelId };
  }

  it("clears the returned record, and adds no notice, on an ACCEPTED cancel ack", () => {
    const setup = retainedAfterReconnect();
    harness = setup.started;
    const noticesBefore = harness.handle.store.getState().errorNotices;

    ack(harness, {
      clientActionId: setup.cancelId,
      action: "queueCancel",
      status: "accepted",
    });

    const state = harness.handle.store.getState();
    expect(state.queueEditRecords).toEqual({});
    expect(hasUnconfirmedQueueEdit(state.queueEditRecords)).toBe(false);
    expect(state.errorNotices).toEqual(noticesBefore);
  });

  it("keeps the returned record on a REJECTED cancel ack", () => {
    const setup = retainedAfterReconnect();
    harness = setup.started;

    ack(harness, {
      clientActionId: setup.cancelId,
      action: "queueCancel",
      status: "rejected",
    });

    // The rejection really was applied: the cancel is no longer pending.
    const state = harness.handle.store.getState();
    expect(state.pendingActions[setup.cancelId]).toBeUndefined();
    expect(state.queueEditRecords[setup.editActionId]?.contentReturned).toBe(
      true,
    );
    expect(hasUnconfirmedQueueEdit(state.queueEditRecords)).toBe(true);
  });
});

describe("a row that drains after the settings frame was seen applied", () => {
  it("reports the follow-up alone when the message that arrives holds the earlier text", () => {
    harness = openWithQueuedRow();
    const { editActionId, followUpActionId } = submitEdit(
      harness,
      "save",
      OTHER_SETTINGS,
      [],
    );
    // The row comes back with the earlier text beside the requested settings.
    reconnectWithItems(harness, [
      { ...queuedRow(ORIGINAL), settings: OTHER_SETTINGS },
    ]);
    const kept = harness.handle.store.getState().queueEditRecords[editActionId];
    expect(kept?.followUp).toBe("accepted");
    expect(kept?.contentReturned).toBe(true);
    expect(
      harness.handle.store.getState().failedSendRestoration?.content,
    ).toEqual(EDITED);

    emitQueue(harness, []);
    acceptQueuedMessage(harness, ORIGINAL);

    const state = harness.handle.store.getState();
    const told = state.errorNotices.filter(
      (notice) => notice.code === QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
    );
    expect(told).toHaveLength(1);
    expect(told[0].clientActionId).toBe(followUpActionId);
    expect(state.queueEditRecords).toEqual({});
    expect(sendFrameCount(harness)).toBe(0);
  });
});

describe("a saved-after-return notice for a follow-up the host refused", () => {
  it.each([
    { reason: "That profile no longer exists. Choose a profile." },
    { reason: "" },
    { reason: null },
  ])(
    "puts Was removed above the saved-after-return sentence for reason $reason",
    ({ reason }) => {
      harness = openWithQueuedRow();
      const { editActionId, followUpActionId } = submitEdit(
        harness,
        "save",
        OTHER_SETTINGS,
        [],
      );
      ackWithCode(harness, {
        clientActionId: followUpActionId,
        action: "queueSettingsUpdate",
        status: "rejected",
        reason,
        code: "removed-by-person",
      });
      hostNotice(harness, followUpActionId);

      reconnectWithItems(harness, [queuedRow(ORIGINAL)]);
      const kept =
        harness.handle.store.getState().queueEditRecords[editActionId];
      expect(kept?.followUp).toBe("rejected");
      expect(kept?.contentReturned).toBe(true);

      emitQueue(harness, [queuedRow(EDITED)]);

      const told = savedAfterReturnNotices(harness);
      expect(told).toHaveLength(1);
      expect(told[0].message).toBe(
        "Was removed\nYour edit to a queued message was saved after all. Its settings/steering were not applied. The copy handed back to you is a duplicate - do not send it again.",
      );
      expect(harness.handle.store.getState().queueEditRecords).toEqual({});
    },
  );
});

describe("the saved-after-return notice survives the ordinary ring until delivered", () => {
  function floodOrdinaryNotices(target: Harness): void {
    for (let index = 0; index < MAX_ERROR_NOTICE_RECORDS * 2; index += 1) {
      target.callbacks().onErrorNotice({
        kind: "errorNotice",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        notice: {
          code: "APPROVAL_NOT_PENDING",
          message: `The approval request is no longer pending (${index}).`,
          severity: "warning",
          clientActionId: `approval-${index}`,
        },
      });
    }
  }

  it("keeps the undelivered notice while an ordinary warning in the same position is evicted", () => {
    harness = openWithQueuedRow();
    submitEdit(harness, "save", SETTINGS, []);
    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);
    emitQueue(harness, [queuedRow(EDITED)]);
    expect(savedAfterReturnNotices(harness)).toHaveLength(1);
    // An ordinary warning appended right behind it: the positive control.
    harness.callbacks().onErrorNotice({
      kind: "errorNotice",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      notice: {
        code: "APPROVAL_NOT_PENDING",
        message: "control",
        severity: "warning",
        clientActionId: "ordinary-control",
      },
    });

    floodOrdinaryNotices(harness);

    const notices = harness.handle.store.getState().errorNotices;
    // The ring did rotate ordinary history...
    expect(
      notices.some((notice) => notice.clientActionId === "ordinary-control"),
    ).toBe(false);
    expect(
      notices.filter((notice) => notice.code === "APPROVAL_NOT_PENDING").length,
    ).toBeLessThanOrEqual(MAX_ERROR_NOTICE_RECORDS);
    // ...and left the undelivered saved-after-return notice alone.
    expect(savedAfterReturnNotices(harness)).toHaveLength(1);
  });
});

describe("the saved-after-return notice keeps the computer's reason under another code", () => {
  it("keeps the parenthetical reason in the saved-after-return notice", () => {
    harness = openWithQueuedRow();
    const { followUpActionId } = submitEdit(
      harness,
      "save",
      OTHER_SETTINGS,
      [],
    );
    ackWithCode(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
      reason: "That profile no longer exists. Choose a profile.",
      code: "RPC_ERROR",
    });
    hostNotice(harness, followUpActionId);
    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);
    emitQueue(harness, [queuedRow(EDITED)]);

    expect(savedAfterReturnNotices(harness)).toHaveLength(1);
    expect(savedAfterReturnNotices(harness)[0].message).toBe(
      "Your edit to a queued message was saved after all. Its settings/steering were not applied (That profile no longer exists. Choose a profile). The copy handed back to you is a duplicate - do not send it again.",
    );
  });
});

describe("a refused queue edit retracts this host's blob acks (finding 8)", () => {
  const WIRE_HASH = "d".repeat(64);
  const ACK_CLIENT: DraftBlobClient = {
    request: (() =>
      Promise.resolve({})) as HostRequester<HostRpcRegistry>["request"],
    requestWithOptions: (() =>
      Promise.resolve({
        ok: true,
      })) as HostRequester<HostRpcRegistry>["requestWithOptions"],
  };
  const WIRE_ONLY_IMAGE: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "crop.png",
              mimeType: "image/png",
              size: 4,
              hash: WIRE_HASH,
            },
          },
          { type: "text", text: "the corrected text" },
        ],
      },
    ],
  };

  it("forgets a hash present only in the frame's document, not in the composer's", async () => {
    await putDraftBlobs(HOST_ID, ACK_CLIENT, [WIRE_HASH], OWNER_ID);
    expect(isDraftBlobConfirmed(HOST_ID, WIRE_HASH, OWNER_ID)).toBe(true);

    harness = openWithQueuedRow();
    // The composer's own document names no image; the frame's does (an
    // annotation crop is added on the way out).
    const editActionId = harness.handle.store.getState().submitQueueEdit({
      queueItemId: QUEUE_ITEM_ID,
      editSessionId: EDIT_SESSION_ID,
      content: sendable(WIRE_ONLY_IMAGE),
      restore: { content: EDITED, browserAnnotations: [] },
      settings: SETTINGS,
      intent: "save",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-1",
    });
    if (editActionId === null) throw new Error("expected the edit to dispatch");
    // Nothing is forgotten by submitting.
    expect(isDraftBlobConfirmed(HOST_ID, WIRE_HASH, OWNER_ID)).toBe(true);

    ack(harness, {
      clientActionId: editActionId,
      action: "queueEdit",
      status: "rejected",
    });

    // The refusal really handed the text back (the path ran)...
    expect(
      harness.handle.store.getState().failedSendRestoration?.content,
    ).toEqual(EDITED);
    // ...and the wire-only hash is no longer believed to be on this host.
    expect(isDraftBlobConfirmed(HOST_ID, WIRE_HASH, OWNER_ID)).toBe(false);
  });
});

const OWNER_SLOT: WorktreeStagingKey = {
  surface: "owner",
  hostId: HOST_ID,
  epicId: EPIC_ID,
  ownerKind: "chat",
  ownerId: CHAT_ID,
};
const EDIT_SESSION_ID = "edit-session-1";
const EDIT_SLOT = queueEditStagingKey(HOST_ID, EPIC_ID, CHAT_ID, {
  queueItemId: QUEUE_ITEM_ID,
  sessionId: EDIT_SESSION_ID,
});

function localIntent(...paths: ReadonlyArray<string>): WorktreeIntent {
  return {
    entries: paths.map((workspacePath) => ({
      kind: "local",
      workspacePath,
      repoIdentifier: null,
      isPrimary: false,
    })),
  };
}

function stageEditPicks(...paths: ReadonlyArray<string>): void {
  useWorktreeIntentStagingStore
    .getState()
    .setIntent(EDIT_SLOT, localIntent(...paths));
}

function sentQueueEdit(harness: Harness): WorktreeIntent | null {
  const frame = harness.sent.find((entry) => entry.kind === "queueEdit");
  if (frame?.kind !== "queueEdit")
    throw new Error("expected a queueEdit frame");
  return frame.worktreeIntent;
}

function saveEdit(h: Harness, intent: "save" | "steer"): string {
  const id = h.handle.store.getState().submitQueueEdit({
    queueItemId: QUEUE_ITEM_ID,
    editSessionId: EDIT_SESSION_ID,
    content: sendable(EDITED),
    restore: { content: EDITED, browserAnnotations: [] },
    settings: SETTINGS,
    intent,
    steerRestartConfirmed: false,
    steerInitiatorId: "tile-1",
  });
  if (id === null) throw new Error("expected the edit to dispatch");
  return id;
}

const LOCAL_BINDING_A: WorktreeBinding = {
  entries: [
    {
      workspacePath: "/repo/a",
      mode: "local",
      repoIdentifier: null,
      worktreePath: null,
      branch: "main",
      isPrimary: true,
      isImported: false,
      setupState: "not_required",
      setupTerminalSessionId: null,
      setupExitCode: null,
      setupFailedAt: null,
      createdAt: 1,
      ownedSubmodules: [],
    },
  ],
};

describe("a queue edit carries the folders picked while editing", () => {
  beforeEach(() => {
    openQueueEditStaging(EDIT_SLOT);
  });

  it("sends only the folder the edit changed, and takes the edit's slot", () => {
    harness = createHarness(true);
    harness.callbacks().onConnectionStatus("open", null, null, null);
    // The row already runs /repo/b locally, so re-picking it changes nothing.
    emitSnapshot(harness, [
      { ...queuedRow(ORIGINAL), worktreeIntent: localIntent("/repo/b") },
    ]);
    stageEditPicks("/repo/a", "/repo/b");

    saveEdit(harness, "save");

    expect(sentQueueEdit(harness)).toEqual(localIntent("/repo/a"));
    expect(readStagedWorktreeIntent(EDIT_SLOT)).toBeNull();
  });

  it.each(["connecting", "reconnecting", "closed"] as const)(
    "reads the gating line as unknown, not unsupported, while the stream is %s after it was open",
    (status) => {
      harness = openWithQueuedRowOnLine(true);
      expect(
        harness.handle.store.getState().queuedWorktreeIntentProtocolSupported,
      ).toBe(true);

      harness.callbacks().onConnectionStatus(status, null, null, null);

      expect(
        harness.handle.store.getState().queuedWorktreeIntentProtocolSupported,
      ).toBeNull();
    },
  );

  it("reads the gating line as unsupported once an open stream's probe answers false", () => {
    harness = openWithQueuedRowOnLine(false);

    expect(
      harness.handle.store.getState().queuedWorktreeIntentProtocolSupported,
    ).toBe(false);
  });

  it("sends a Local pick on a chat bound Local as no folder change, and stays a steer", () => {
    harness = createHarness(true);
    harness.callbacks().onConnectionStatus("open", null, null, null);
    emitSnapshotBoundTo(harness, [queuedRow(ORIGINAL)], LOCAL_BINDING_A);
    stageEditPicks("/repo/a");

    const editActionId = saveEdit(harness, "steer");

    expect(sentQueueEdit(harness)).toBeNull();
    expect(harness.sent.at(-1)?.kind).toBe("queueSteerNow");
    expect(
      harness.handle.store.getState().queueEditRecords[editActionId]?.intent,
    ).toBe("steer");
  });

  it("sends the owed worktree, re-picked over a Local binding, as no folder change, and stays a steer", () => {
    const owed: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: "/repo/a",
          repoIdentifier: null,
          isPrimary: false,
          branch: {
            type: "new",
            name: "feat-owed",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };
    harness = createHarness(true);
    harness.callbacks().onConnectionStatus("open", null, null, null);
    emitSnapshotBoundTo(harness, [queuedRow(ORIGINAL)], LOCAL_BINDING_A);
    harness.handle.store.setState({
      messageDelivery: {
        messageId: "message-1",
        revision: 1,
        state: { phase: "pending" },
        worktreeIntent: owed,
      },
    });
    useWorktreeIntentStagingStore.getState().setIntent(EDIT_SLOT, owed);

    const editActionId = saveEdit(harness, "steer");

    expect(sentQueueEdit(harness)).toBeNull();
    expect(harness.sent.at(-1)?.kind).toBe("queueSteerNow");
    expect(
      harness.handle.store.getState().queueEditRecords[editActionId]?.intent,
    ).toBe("steer");
  });

  it("sends null when no folder was picked", () => {
    harness = openWithQueuedRowOnLine(true);

    saveEdit(harness, "save");

    expect(sentQueueEdit(harness)).toBeNull();
  });

  it.each([
    { line: "below the gating minor", supported: false },
    { line: "without the probe", supported: null },
  ])(
    "refuses an edit whose picks change folders $line: nothing is sent, no record is made, the slot keeps the picks",
    ({ supported }) => {
      harness = openWithQueuedRowOnLine(supported);
      stageEditPicks("/repo/a");

      const id = harness.handle.store.getState().submitQueueEdit({
        queueItemId: QUEUE_ITEM_ID,
        editSessionId: EDIT_SESSION_ID,
        content: sendable(EDITED),
        restore: { content: EDITED, browserAnnotations: [] },
        settings: SETTINGS,
        intent: "save",
        steerRestartConfirmed: false,
        steerInitiatorId: "tile-1",
      });

      expect(id).toBeNull();
      expect(harness.sent).toEqual([]);
      expect(harness.handle.store.getState().queueEditRecords).toEqual({});
      expect(readStagedWorktreeIntent(EDIT_SLOT)).toEqual(
        localIntent("/repo/a"),
      );
    },
  );

  it("still saves a text-only edit below the gating minor, carrying no folders", () => {
    harness = openWithQueuedRowOnLine(false);

    saveEdit(harness, "save");

    expect(sentQueueEdit(harness)).toBeNull();
  });

  it("refuses to submit while the edit's slot is suspended", () => {
    harness = openWithQueuedRowOnLine(true);
    useWorktreeIntentStagingStore.getState().setIntent(EDIT_SLOT, {
      entries: [
        {
          kind: "import",
          workspacePath: "/repo/a",
          repoIdentifier: null,
          isPrimary: false,
          worktreePath: "/wt/a",
        },
      ],
    });
    // A non-Local pick whose folder metadata is still unresolved.
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(EDIT_SLOT, ["/repo/a"]);

    const id = harness.handle.store.getState().submitQueueEdit({
      queueItemId: QUEUE_ITEM_ID,
      editSessionId: EDIT_SESSION_ID,
      content: sendable(EDITED),
      restore: { content: EDITED, browserAnnotations: [] },
      settings: SETTINGS,
      intent: "save",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-1",
    });

    expect(id).toBeNull();
    expect(harness.sent.filter((f) => f.kind === "queueEdit")).toEqual([]);
  });

  it("makes a save-and-steer that changes a folder a settings update", () => {
    harness = openWithQueuedRowOnLine(true);
    stageEditPicks("/repo/a");

    const editActionId = saveEdit(harness, "steer");

    expect(harness.sent.at(-1)?.kind).toBe("queueSettingsUpdate");
    expect(harness.sent.some((f) => f.kind === "queueSteerNow")).toBe(false);
    expect(
      harness.handle.store.getState().queueEditRecords[editActionId]?.intent,
    ).toBe("save");
  });

  it("keeps a save-and-steer that changes no folder a steer", () => {
    harness = openWithQueuedRowOnLine(true);

    const editActionId = saveEdit(harness, "steer");

    expect(harness.sent.at(-1)?.kind).toBe("queueSteerNow");
    expect(
      harness.handle.store.getState().queueEditRecords[editActionId]?.intent,
    ).toBe("steer");
  });

  describe("when the host refuses the edit", () => {
    const REMOVED_WORKTREE = "/wt/gone";

    function refuseEditWithPicks(): { readonly editActionId: string } {
      const open = openWithQueuedRowOnLine(true);
      harness = open;
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(OWNER_SLOT, localIntent("/repo/earlier"));
      stageEditPicks("/repo/a");
      const editActionId = saveEdit(open, "save");
      ack(open, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
      });
      return { editActionId };
    }

    function ownerSlot(): WorktreeIntent | null {
      return readStagedWorktreeIntent(OWNER_SLOT);
    }

    function restoredNotice(h: Harness) {
      return h.handle.store
        .getState()
        .errorNotices.find(
          (notice) => notice.code === SEND_RESTORED_NOTICE_CODE,
        );
    }

    it("holds the folders on the restoration and leaves the chat's own slot alone until the composer takes the text", () => {
      refuseEditWithPicks();

      const restoration =
        harness?.handle.store.getState().failedSendRestoration ?? null;
      expect(restoration?.content).toEqual(EDITED);
      expect(restoration?.worktreeIntent).toEqual(localIntent("/repo/a"));
      expect(ownerSlot()).toEqual(localIntent("/repo/earlier"));
    });

    it("stages the folders on the chat's slot, merged over an earlier pick on another folder, when the composer takes the text", () => {
      const { editActionId } = refuseEditWithPicks();

      harness?.handle.store.getState().ackFailedSendRestoration(editActionId);

      expect(ownerSlot()).toEqual(localIntent("/repo/earlier", "/repo/a"));
    });

    it("never writes the chat's slot, and names the folder for a re-pick, when the draft is displaced", () => {
      const { editActionId } = refuseEditWithPicks();

      harness?.handle.store.getState().stateFailedSendRestoration(editActionId);

      expect(ownerSlot()).toEqual(localIntent("/repo/earlier"));
      expect(
        harness?.handle.store.getState().lastCopyPrompts[editActionId]?.reason,
      ).toContain(
        "It was staged to run in the folder checkout /repo/a - re-pick that before resending",
      );
    });

    it("never writes the chat's slot when the session is disposed before the composer takes the text", () => {
      refuseEditWithPicks();

      harness?.handle.dispose();

      expect(ownerSlot()).toEqual(localIntent("/repo/earlier"));
    });

    it("names the folder, and writes no slot, when the restoration slot is already held by another draft", () => {
      const open = openWithQueuedRowOnLine(true);
      harness = open;
      rejectSendIntoRestorationSlot(open);
      stageEditPicks("/repo/a");
      const editActionId = saveEdit(open, "save");

      ack(open, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
      });

      expect(
        open.handle.store.getState().lastCopyPrompts[editActionId]?.reason,
      ).toContain("It was staged to run in the folder checkout /repo/a");
      expect(ownerSlot()).toBeNull();
    });

    it("drops a worktree removed from the host before the composer took the text", () => {
      const open = openWithQueuedRowOnLine(true);
      harness = open;
      useWorktreeIntentStagingStore.getState().setIntent(EDIT_SLOT, {
        entries: [
          ...localIntent("/repo/a").entries,
          {
            kind: "import",
            workspacePath: "/repo/b",
            repoIdentifier: null,
            isPrimary: false,
            worktreePath: REMOVED_WORKTREE,
          },
        ],
      });
      const editActionId = saveEdit(open, "save");
      ack(open, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
      });
      useWorktreeIntentStagingStore
        .getState()
        .purgeRemovedWorktreeIntents(HOST_ID, {
          worktreePaths: new Set([REMOVED_WORKTREE]),
          branches: [],
        });

      open.handle.store.getState().ackFailedSendRestoration(editActionId);

      expect(ownerSlot()).toEqual(localIntent("/repo/a"));
      expect(restoredNotice(open)?.message).toMatch(
        / Its staged worktree the existing worktree \/wt\/gone in \/repo\/b no longer exists; the rest of its staging came back, so check the binding before resending\.$/,
      );
    });

    it("says nothing was restored when every folder was removed", () => {
      const open = openWithQueuedRowOnLine(true);
      harness = open;
      useWorktreeIntentStagingStore.getState().setIntent(EDIT_SLOT, {
        entries: [
          {
            kind: "import",
            workspacePath: "/repo/b",
            repoIdentifier: null,
            isPrimary: false,
            worktreePath: REMOVED_WORKTREE,
          },
        ],
      });
      const editActionId = saveEdit(open, "save");
      ack(open, {
        clientActionId: editActionId,
        action: "queueEdit",
        status: "rejected",
      });
      useWorktreeIntentStagingStore
        .getState()
        .purgeRemovedWorktreeIntents(HOST_ID, {
          worktreePaths: new Set([REMOVED_WORKTREE]),
          branches: [],
        });

      open.handle.store.getState().ackFailedSendRestoration(editActionId);

      expect(ownerSlot()).toBeNull();
      expect(restoredNotice(open)?.message).toMatch(
        / Its staged worktree the existing worktree \/wt\/gone no longer exists, so it was not restored\.$/,
      );
    });
  });
});

describe("a folders-only queue edit that a reconnect leaves unconfirmed", () => {
  beforeEach(() => {
    openQueueEditStaging(EDIT_SLOT);
  });

  /** The edit changes the folders and nothing else; the settings ask for more. */
  function submitFoldersOnlyEdit(h: Harness): string {
    stageEditPicks("/repo/a");
    const editActionId = h.handle.store.getState().submitQueueEdit({
      queueItemId: QUEUE_ITEM_ID,
      editSessionId: EDIT_SESSION_ID,
      content: sendable(ORIGINAL),
      restore: { content: ORIGINAL, browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "save",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-1",
    });
    if (editActionId === null) throw new Error("expected the edit to dispatch");
    const followUp = h.sent.at(-1);
    if (followUp?.kind !== "queueSettingsUpdate") {
      throw new Error("expected a queueSettingsUpdate frame");
    }
    return followUp.clientActionId;
  }

  function workspaceNotice(h: Harness) {
    return h.handle.store
      .getState()
      .errorNotices.find(
        (notice) =>
          notice.code === QUEUE_EDIT_WORKSPACE_UNCONFIRMED_NOTICE_CODE,
      );
  }

  it("tells the person what became of the settings frame when the host refused it", () => {
    harness = openWithQueuedRowOnLine(true);
    const followUpActionId = submitFoldersOnlyEdit(harness);
    ackWithCode(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "rejected",
      reason: "Settings are locked.",
      code: "SETTINGS_LOCKED",
    });

    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);

    expect(workspaceNotice(harness)?.message).toBe(
      "The folder change for a queued message could not be confirmed. Its settings/steering were not applied (Settings are locked).",
    );
  });

  it("says the settings frame was applied when the host took it", () => {
    harness = openWithQueuedRowOnLine(true);
    const followUpActionId = submitFoldersOnlyEdit(harness);
    ack(harness, {
      clientActionId: followUpActionId,
      action: "queueSettingsUpdate",
      status: "accepted",
    });

    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);

    expect(workspaceNotice(harness)?.message).toBe(
      "The folder change for a queued message could not be confirmed. Its settings/steering were applied.",
    );
  });

  it("says the settings frame was not confirmed when the host never answered it", () => {
    harness = openWithQueuedRowOnLine(true);
    submitFoldersOnlyEdit(harness);

    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);

    expect(workspaceNotice(harness)?.message).toBe(
      "The folder change for a queued message could not be confirmed. Its settings/steering were not confirmed.",
    );
  });

  it("keeps the chat from being evicted until the notice is delivered", () => {
    harness = openWithQueuedRowOnLine(true);
    submitFoldersOnlyEdit(harness);

    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);

    const notice = workspaceNotice(harness);
    if (notice === undefined) throw new Error("expected the notice");
    expect(chatCapHasActiveWork(harness.handle, null)).toBe(true);

    harness.handle.store.getState().markNoticeDelivered(notice);

    expect(chatCapHasActiveWork(harness.handle, null)).toBe(false);
  });

  it("holds the epic's park until the notice is delivered", () => {
    harness = openWithQueuedRowOnLine(true);
    const handle = harness.handle;
    const registry = new ChatSessionRegistry({
      idleTtlMs: 60 * 60 * 1_000,
      maxWarmSessions: 8,
    });
    registry.acquire(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
        scopeKey: "queue-edit-park",
      },
      () => handle,
    );
    submitFoldersOnlyEdit(harness);
    reconnectWithItems(harness, [queuedRow(ORIGINAL)]);
    const notice = workspaceNotice(harness);
    if (notice === undefined) throw new Error("expected the notice");
    expect(registry.unsettledWorkForEpic(EPIC_ID).unsettled).toBe(true);

    handle.store.getState().markNoticeDelivered(notice);

    expect(registry.unsettledWorkForEpic(EPIC_ID).unsettled).toBe(false);
  });
});
