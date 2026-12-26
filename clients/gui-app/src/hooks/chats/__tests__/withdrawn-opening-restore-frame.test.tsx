import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatMessageDeliveryV169 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { Chat, Message } from "@traycer/protocol/persistence/epic/schemas";
import { useChatMessageDeliveryRestoreDriver } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  createChatSessionStore,
  withdrawnMessageDeliveryId,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { COMPOSER_DRAFTS_KEY } from "@traycer-clients/shared/draft-entry-operations";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { clickSaveRetry } from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import * as reportableToast from "@/lib/reportable-error-toast";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";

const EPIC_ID = "epic-withdrawn-restore-frame";
const CHAT_ID = "chat-withdrawn-restore-frame";
const OTHER_CHAT_ID = "other-chat";
const ADDRESS: ChatDraftAddress = { epicId: EPIC_ID, chatId: CHAT_ID };
const OTHER_ADDRESS: ChatDraftAddress = {
  epicId: EPIC_ID,
  chatId: OTHER_CHAT_ID,
};
const OWNER_ID = "owner-withdrawn-restore-frame";
const HOST_ID = "host-withdrawn-restore-frame";

const RESTORED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "restored prompt" }] },
  ],
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: (_sender, reasoningEffort) => reasoningEffort,
  resolveAgentServiceTierLabel: (_sender, serviceTier) => serviceTier,
  contentBlocksPreview: () => "",
};

const PENDING_JOURNAL_KEY = phoneDraftRowKey(
  COMPOSER_DRAFTS_KEY,
  OWNER_ID,
  "pending",
  "active",
);

function typedDraft(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function imageOnlyDraft(id: string, hashChar: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id,
              fileName: `${id}.png`,
              mimeType: "image/png",
              size: 12,
              hash: hashChar.repeat(64),
            },
          },
        ],
      },
    ],
  };
}

function imagePromptDraft(
  id: string,
  hashChar: string,
  text: string,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id,
              fileName: `${id}.png`,
              mimeType: "image/png",
              size: 12,
              hash: hashChar.repeat(64),
            },
          },
          { type: "text", text },
        ],
      },
    ],
  };
}

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  callbacks(): ChatStreamCallbacks;
}

let locks: ComposerWebLocks;
let handles: ChatSessionStoreHandle[] = [];
let activeLockHold: { release: () => void } | null = null;

function holdLock(): void {
  activeLockHold?.release();
  activeLockHold = locks.hold();
}

function releaseLock(): void {
  activeLockHold?.release();
  activeLockHold = null;
}

async function settleRestore(): Promise<void> {
  releaseLock();
  await act(async () => {
    await locks.idle();
  });
}

function createHarness(chatId: string): Harness {
  const sent: ChatSubscribeClientFrame[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId,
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
  handles.push(handle);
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
    readonly chatId: string;
    readonly messages: ReadonlyArray<Message>;
    readonly messageDelivery: ChatMessageDeliveryV169 | null;
  },
): void {
  callbacks.onConnectionStatus("open", null, null, null);
  const chat: Chat = {
    id: options.chatId,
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
    messages: [...options.messages],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: options.chatId,
    snapshot: {
      chat,
      access: {
        role: "owner",
        ownerUserId: OWNER_ID,
        canAct: true,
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
      messageDelivery: options.messageDelivery,
    },
  });
}

function emitMessageDeliveryChanged(
  callbacks: ChatStreamCallbacks,
  chatId: string,
  delivery: ChatMessageDeliveryV169 | null,
): void {
  callbacks.onMessageDeliveryChanged({
    kind: "messageDeliveryChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    delivery,
  });
}

function pendingDelivery(
  messageId: string,
  revision: number,
): ChatMessageDeliveryV169 {
  return {
    messageId,
    revision,
    state: { phase: "pending" },
    worktreeIntent: null,
  };
}

function withdrawnDelivery(
  messageId: string,
  revision: number,
  restore: JsonContent,
): ChatMessageDeliveryV169 {
  return {
    messageId,
    revision,
    state: {
      phase: "withdrawn",
      code: "MESSAGE_START_INTERRUPTED",
      reason: "The opening message was not sent. Retry when ready.",
      missingHashes: [],
      restore: { content: restore },
      restoreClaimed: false,
    },
    worktreeIntent: null,
  };
}

function storedUserMessage(messageId: string, content: JsonContent): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content, browserAnnotations: [] },
    timestamp: 1000,
    sessionAnchor: null,
  };
}

function sendOpeningPrompt(
  harness: Harness,
  content: JsonContent,
): { readonly clientActionId: string; readonly messageId: string } {
  const box: {
    value: {
      readonly clientActionId: string;
      readonly messageId: string;
    } | null;
  } = { value: null };
  act(() => {
    box.value = harness.handle.store.getState().sendMessage({
      content: sendable(content),
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      attachments: buildAttachmentsFromJSONContent(content),
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: [] },
    });
  });
  if (box.value === null) throw new Error("sendMessage was refused");
  return box.value;
}

function restoredFrames(
  harness: Harness,
): ReadonlyArray<
  Extract<
    ChatSubscribeClientFrame,
    { readonly kind: "messageDeliveryRestored" }
  >
> {
  return harness.sent.filter(
    (
      frame,
    ): frame is Extract<
      ChatSubscribeClientFrame,
      { readonly kind: "messageDeliveryRestored" }
    > => frame.kind === "messageDeliveryRestored",
  );
}

function targetAt(address: ChatDraftAddress | null): ChatRestoreDraftTarget {
  return { resolve: () => address };
}

interface RestoreFrameHarnessProps {
  readonly handle: ChatSessionStoreHandle;
  readonly draftTarget: ChatRestoreDraftTarget;
  readonly ownerId: string;
}

function useRestoreFrameHarness(
  props: RestoreFrameHarnessProps,
): ReadonlyArray<ChatMessage> {
  useChatMessageDeliveryRestoreDriver({
    waitingForFollowUps: false,
    handle: props.handle,
    draftTarget: props.draftTarget,
    profileUserId: OWNER_ID,
  });
  const session = useStore(
    props.handle.store,
    useShallow((s) => ({
      messages: s.messages,
      events: s.events,
      transcriptRowContext: s.transcriptRowContext,
      pendingUserMessages: s.pendingUserMessages,
      pendingTurn: s.pendingTurn,
      turnObservedAt: s.turnObservedAt,
      queueItems: s.queue.items,
      messageDelivery: s.messageDelivery,
      liveAssistantMessage: s.liveAssistantMessage,
      activeTurn: s.activeTurn,
      restorePending: Reflect.get(s, "messageDeliveryRestorePending"),
    })),
  );
  const restoringWithdrawnDelivery =
    session.restorePending &&
    session.messageDelivery?.state.phase === "withdrawn" &&
    session.messageDelivery.state.restore !== null
      ? {
          messageId: session.messageDelivery.messageId,
          content: session.messageDelivery.state.restore.content,
        }
      : null;
  const input: RenderedMessagesInput = {
    messages: session.messages,
    events: session.events,
    rowContext: session.transcriptRowContext,
    setupCardWindows: [],
    pendingUserMessages: session.pendingUserMessages,
    pendingTurn: session.pendingTurn,
    turnObservedAt: session.turnObservedAt,
    queueItems: session.queueItems,
    withdrawnMessageId: withdrawnMessageDeliveryId(session.messageDelivery),
    restoringWithdrawnDelivery,
    liveAssistantMessage: session.liveAssistantMessage,
    activeTurn: session.activeTurn,
    runStatus: "idle",
    epicId: props.handle.epicId,
    ownerId: props.ownerId,
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  return useRenderedMessages(input, DISPLAY_CONTEXT);
}

function mountRestoreFrameHarness(initial: RestoreFrameHarnessProps) {
  return renderHook(
    (props: RestoreFrameHarnessProps) => useRestoreFrameHarness(props),
    { initialProps: initial },
  );
}

function restorePendingFlag(handle: ChatSessionStoreHandle): unknown {
  return Reflect.get(handle.store.getState(), "messageDeliveryRestorePending");
}

function renderedIds(rows: ReadonlyArray<ChatMessage>): ReadonlyArray<string> {
  return rows.map((row) => row.id);
}

beforeEach(async () => {
  window.localStorage.clear();
  locks = installComposerWebLocks();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
    profile: {
      userId: OWNER_ID,
      userName: OWNER_ID,
      email: `${OWNER_ID}@example.test`,
    },
  });
  await useComposerDraftStore.persist.rehydrate();
  await locks.idle();
  handles = [];
  activeLockHold = null;
});

afterEach(async () => {
  vi.useRealTimers();
  releaseLock();
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  for (const handle of handles) handle.dispose();
  await locks.idle();
  removeComposerWebLocks();
  window.localStorage.clear();
});

describe("withdrawn opening restore frame handoff", () => {
  it("(a1) keeps an optimistic opening row in the transcript while async restore is in flight, then drops it once the composer holds the prompt", async () => {
    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness({
      handle: harness.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });
    const sent = sendOpeningPrompt(harness, RESTORED);
    expect(renderedIds(view.result.current)).toContain(sent.messageId);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });

    expect(renderedIds(view.result.current)).toContain(sent.messageId);
    expect(restorePendingFlag(harness.handle)).toBe(true);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    await settleRestore();

    expect(restorePendingFlag(harness.handle)).toBe(false);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
  });

  it("(a2) remembers a stored user row across host removal mid-restore until the async restore settles", async () => {
    const harness = createHarness(CHAT_ID);
    const messageId = "message-stored-1";
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [storedUserMessage(messageId, RESTORED)],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness({
      handle: harness.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });
    expect(renderedIds(view.result.current)).toContain(messageId);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(messageId, 1, RESTORED),
      );
    });
    expect(renderedIds(view.result.current)).toContain(messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    act(() => {
      emitSnapshot(harness.callbacks(), {
        chatId: CHAT_ID,
        messages: [],
        messageDelivery: withdrawnDelivery(messageId, 1, RESTORED),
      });
    });

    expect(renderedIds(view.result.current)).toContain(messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    await settleRestore();

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).not.toContain(messageId);
  });

  it("(b) drops the held row once a QuotaExceededError restore settles while leaving Retry able to restore the prompt", async () => {
    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness({
      handle: harness.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });
    const sent = sendOpeningPrompt(harness, RESTORED);
    const notices = vi.spyOn(reportableToast, "reportableErrorToast");
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    let refuse = true;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (
          refuse &&
          this === window.localStorage &&
          name === PENDING_JOURNAL_KEY
        ) {
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(name, value);
      });
    try {
      holdLock();
      act(() => {
        emitMessageDeliveryChanged(
          harness.callbacks(),
          CHAT_ID,
          withdrawnDelivery(sent.messageId, 1, RESTORED),
        );
      });

      expect(renderedIds(view.result.current)).toContain(sent.messageId);
      expect(restorePendingFlag(harness.handle)).toBe(true);

      await settleRestore();

      expect(restorePendingFlag(harness.handle)).toBe(false);
      expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
      expect(
        harness.handle.store.getState().peekMessageDeliveryRestoration(),
      ).not.toBeNull();
      expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
      expect(restoredFrames(harness)).toHaveLength(0);

      const notice = notices.mock.calls.find(
        ([message]) => message === "Your draft hasn't been saved.",
      );
      refuse = false;
      act(() => clickSaveRetry(notice?.[1]?.action));
      await settleRestore();

      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
      expect(
        harness.handle.store.getState().peekMessageDeliveryRestoration(),
      ).toBeNull();
      expect(restoredFrames(harness)).toHaveLength(1);
    } finally {
      write.mockRestore();
      notices.mockRestore();
    }
  });

  it("(c) holds the withdrawn row while the composer already holds a new draft, then prepends the restored prompt and drops the row", async () => {
    const existing = typedDraft("my typed draft");
    useComposerDraftStore.getState().replaceDraft(ADDRESS, existing, null);
    await settleRestore();

    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness({
      handle: harness.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });
    const sent = sendOpeningPrompt(harness, RESTORED);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });

    expect(renderedIds(view.result.current)).toContain(sent.messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(existing);

    await settleRestore();

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      appendBlocks(RESTORED, existing.content ?? []),
    );
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
  });

  it("(d) preserves image attachments on the held row mid-restore, then merges both attachments into the composer and drops the row", async () => {
    const existingDraft = imageOnlyDraft("img-1", "a");
    const restoredWithImage = imagePromptDraft(
      "img-2",
      "b",
      "restored attachment prompt",
    );
    useComposerDraftStore.getState().replaceDraft(ADDRESS, existingDraft, null);
    await settleRestore();

    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness({
      handle: harness.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });
    const sent = sendOpeningPrompt(harness, restoredWithImage);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, restoredWithImage),
      );
    });

    const heldRow = view.result.current.find(
      (row) => row.id === sent.messageId,
    );
    expect(heldRow).toBeDefined();
    expect(heldRow?.attachments.length).toBeGreaterThan(0);
    expect(heldRow?.attachments[0]?.kind).toBe("image");

    await settleRestore();

    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      appendBlocks(restoredWithImage, existingDraft.content ?? []),
    );
  });

  it("(e) settles both windows cleanly when a second window loses the lock race via receipt", async () => {
    const window1 = createHarness(CHAT_ID);
    const window2 = createHarness(CHAT_ID);
    emitSnapshot(window1.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    emitSnapshot(window2.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });

    const view1 = mountRestoreFrameHarness({
      handle: window1.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });
    const view2 = mountRestoreFrameHarness({
      handle: window2.handle,
      draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      ownerId: CHAT_ID,
    });

    const sent = sendOpeningPrompt(window1, RESTORED);
    act(() => {
      emitMessageDeliveryChanged(
        window1.callbacks(),
        CHAT_ID,
        pendingDelivery(sent.messageId, 1),
      );
      emitMessageDeliveryChanged(
        window2.callbacks(),
        CHAT_ID,
        pendingDelivery(sent.messageId, 1),
      );
    });

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        window1.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 2, RESTORED),
      );
      emitMessageDeliveryChanged(
        window2.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 2, RESTORED),
      );
    });

    expect(renderedIds(view1.result.current)).toContain(sent.messageId);
    expect(renderedIds(view2.result.current)).toContain(sent.messageId);
    expect(restorePendingFlag(window1.handle)).toBe(true);
    expect(restorePendingFlag(window2.handle)).toBe(true);

    await settleRestore();

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(restoredFrames(window1)).toHaveLength(1);
    expect(restoredFrames(window2)).toHaveLength(1);
    expect(restorePendingFlag(window1.handle)).toBe(false);
    expect(restorePendingFlag(window2.handle)).toBe(false);
    expect(renderedIds(view1.result.current)).not.toContain(sent.messageId);
    expect(renderedIds(view2.result.current)).not.toContain(sent.messageId);
  });

  it("(f) never leaks a held row when switching chats mid-restore, and leaves no stuck hold when target mismatches or the driver unmounts", async () => {
    vi.useFakeTimers();

    const chat1 = createHarness(CHAT_ID);
    const otherChat = createHarness(OTHER_CHAT_ID);
    emitSnapshot(chat1.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    emitSnapshot(otherChat.callbacks(), {
      chatId: OTHER_CHAT_ID,
      messages: [],
      messageDelivery: null,
    });

    const view = mountRestoreFrameHarness({
      handle: chat1.handle,
      draftTarget: targetAt(ADDRESS),
      ownerId: CHAT_ID,
    });
    const sent = sendOpeningPrompt(chat1, RESTORED);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        chat1.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });
    expect(renderedIds(view.result.current)).toContain(sent.messageId);
    expect(restorePendingFlag(chat1.handle)).toBe(true);

    view.rerender({
      handle: otherChat.handle,
      draftTarget: targetAt(OTHER_ADDRESS),
      ownerId: OTHER_CHAT_ID,
    });
    expect(renderedIds(view.result.current)).toEqual([]);

    view.rerender({
      handle: chat1.handle,
      draftTarget: targetAt(OTHER_ADDRESS),
      ownerId: CHAT_ID,
    });
    await settleRestore();
    expect(restorePendingFlag(chat1.handle)).toBe(false);
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
    expect(readComposerDraftSnapshot(OTHER_ADDRESS).content).not.toEqual(
      RESTORED,
    );
    expect(
      chat1.handle.store.getState().peekMessageDeliveryRestoration(),
    ).not.toBeNull();

    const unmountHarness = createHarness(CHAT_ID);
    emitSnapshot(unmountHarness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const unmountView = mountRestoreFrameHarness({
      handle: unmountHarness.handle,
      draftTarget: targetAt(ADDRESS),
      ownerId: CHAT_ID,
    });
    const unmountedSent = sendOpeningPrompt(unmountHarness, RESTORED);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        unmountHarness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(unmountedSent.messageId, 1, RESTORED),
      );
    });
    expect(renderedIds(unmountView.result.current)).toContain(
      unmountedSent.messageId,
    );
    expect(restorePendingFlag(unmountHarness.handle)).toBe(true);

    unmountView.unmount();
    await settleRestore();
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(restorePendingFlag(unmountHarness.handle)).toBe(false);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
    expect(restoredFrames(unmountHarness)).toHaveLength(0);
  });

  it("(g) releases the hold after 500 ms when draftTarget returns null so the withdrawn row never stays forever", () => {
    vi.useFakeTimers();

    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness({
      handle: harness.handle,
      draftTarget: targetAt(null),
      ownerId: CHAT_ID,
    });
    const sent = sendOpeningPrompt(harness, RESTORED);

    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });

    expect(renderedIds(view.result.current)).toContain(sent.messageId);
    expect(restorePendingFlag(harness.handle)).toBe(true);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(restorePendingFlag(harness.handle)).toBe(false);
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
    expect(
      harness.handle.store.getState().peekMessageDeliveryRestoration(),
    ).not.toBeNull();
  });
});
