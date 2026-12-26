import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatMessageDeliveryV169 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type {
  ChatQueuedItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  Chat,
  Message,
  UserMessageSender,
} from "@traycer/protocol/persistence/epic/schemas";
import { useChatMessageDeliveryRestoreDriver } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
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
import { PhoneDraftCommits } from "@/lib/persist/phone-draft-commits";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  buildAttachmentsFromJSONContent,
  extractPlainTextFromComposerJSONContent,
} from "@/lib/composer/tiptap-json-content";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import {
  queuedPromptMessageIds,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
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

function makeDisplayContext(
  resolveUserSenderLabel: RenderedMessagesDisplayContext["resolveUserSenderLabel"],
): RenderedMessagesDisplayContext {
  return {
    resolveUserSenderLabel,
    resolveUserSenderAvatarUrl: () => null,
    resolveAgentSenderDisplay: () => ({
      providerLabel: "Claude Code",
      modelLabel: null,
    }),
    resolveAgentReasoningLabel: (_sender, reasoningEffort) => reasoningEffort,
    resolveAgentServiceTierLabel: (_sender, serviceTier) => serviceTier,
    contentBlocksPreview: () => "",
  };
}

const DISPLAY_CONTEXT = makeDisplayContext(() => "You");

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

function pendingInlineImageDraft(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "pending-img",
              fileName: "pending.png",
              mimeType: "image/png",
              size: 4,
              b64content: "AAAA",
            },
          },
        ],
      },
    ],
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
    readonly queueItems?: ReadonlyArray<ChatQueuedItem>;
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
      queue: {
        status: "idle",
        items: [...(options.queueItems ?? [])],
      },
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

function startedDelivery(
  messageId: string,
  revision: number,
): ChatMessageDeliveryV169 {
  return {
    messageId,
    revision,
    state: {
      phase: "started",
      turnId: "turn-started-1",
      assistantMessageId: "assistant-started-1",
    },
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

function storedUserMessage(options: {
  readonly messageId: string;
  readonly content: JsonContent;
  readonly timestamp: number;
  readonly sender: UserMessageSender;
}): Message {
  return {
    role: "user",
    messageId: options.messageId,
    sender: options.sender,
    message: { kind: "user", content: options.content, browserAnnotations: [] },
    timestamp: options.timestamp,
    sessionAnchor: null,
  };
}

function queuedUserPromptItem(options: {
  readonly messageId: string;
  readonly text: string;
  readonly createdAt: number;
}): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${options.messageId}`,
    messageId: options.messageId,
    message: {
      kind: "user",
      content: typedDraft(options.text),
      browserAnnotations: [],
    },
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "same_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: options.createdAt,
    updatedAt: options.createdAt,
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
  readonly displayContext: RenderedMessagesDisplayContext;
  readonly steerByDefault: boolean;
}

function harnessProps(options: {
  readonly handle: ChatSessionStoreHandle;
  readonly draftTarget?: ChatRestoreDraftTarget;
  readonly ownerId?: string;
  readonly displayContext?: RenderedMessagesDisplayContext;
  readonly steerByDefault?: boolean;
}): RestoreFrameHarnessProps {
  return {
    handle: options.handle,
    draftTarget:
      options.draftTarget ?? plainRestoreTarget(EPIC_ID, options.handle.chatId),
    ownerId: options.ownerId ?? options.handle.chatId,
    displayContext: options.displayContext ?? DISPLAY_CONTEXT,
    steerByDefault: options.steerByDefault ?? false,
  };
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
      queue: s.queue,
      messageDelivery: s.messageDelivery,
      restoringWithdrawnMessageId: s.restoringWithdrawnMessageId,
      restoringWithdrawnOrigin: s.restoringWithdrawnOrigin,
      liveAssistantMessage: s.liveAssistantMessage,
      activeTurn: s.activeTurn,
    })),
  );
  const queueSplit = useMemo(
    () => splitWaitingPersonSends(session.queue, props.steerByDefault),
    [session.queue, props.steerByDefault],
  );
  const queuedIds = useMemo(
    () => queuedPromptMessageIds(session.queue.items),
    [session.queue.items],
  );
  const restoringWithdrawnDelivery = useMemo(() => {
    const delivery = session.messageDelivery;
    if (
      delivery === null ||
      session.restoringWithdrawnMessageId !== delivery.messageId ||
      delivery.state.phase !== "withdrawn" ||
      delivery.state.restore === null
    ) {
      return null;
    }
    const origin =
      session.restoringWithdrawnOrigin?.messageId === delivery.messageId
        ? session.restoringWithdrawnOrigin
        : null;
    return {
      messageId: delivery.messageId,
      content: delivery.state.restore.content,
      ...(origin === null
        ? {}
        : {
            timestamp: origin.timestamp,
            sender: origin.sender,
            attachments: origin.attachments,
            browserAnnotations: origin.browserAnnotations,
            settings: origin.settings,
          }),
    };
  }, [
    session.messageDelivery,
    session.restoringWithdrawnMessageId,
    session.restoringWithdrawnOrigin,
  ]);
  const input: RenderedMessagesInput = {
    messages: session.messages,
    events: session.events,
    rowContext: session.transcriptRowContext,
    setupCardWindows: [],
    pendingUserMessages: session.pendingUserMessages,
    pendingTurn: session.pendingTurn,
    turnObservedAt: session.turnObservedAt,
    queuedPromptMessageIds: queuedIds,
    waitingPersonSends: queueSplit.waiting,
    queueItems: queueSplit.panel.items,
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
  return useRenderedMessages(input, props.displayContext);
}

function RestoreFrameView(
  props: RestoreFrameHarnessProps & { readonly address: ChatDraftAddress },
) {
  const rows = useRestoreFrameHarness(props);
  const draft = useComposerDraftStore(
    (state) => state.drafts[chatDraftKey(props.address)],
  );
  const draftText =
    draft === undefined
      ? ""
      : extractPlainTextFromComposerJSONContent(draft.content);
  return (
    <div>
      <div role="log" aria-label="Transcript">
        {rows.map((row) => (
          <article key={row.id} data-message-id={row.id}>
            <span>{row.senderLabel ?? ""}</span>
            <span>{row.content}</span>
          </article>
        ))}
      </div>
      <div role="textbox" aria-label="Composer">
        {draftText}
      </div>
    </div>
  );
}

function mountRestoreFrameHarness(initial: RestoreFrameHarnessProps) {
  return renderHook(
    (props: RestoreFrameHarnessProps) => useRestoreFrameHarness(props),
    { initialProps: initial },
  );
}

function restorePendingId(handle: ChatSessionStoreHandle): string | null {
  return handle.store.getState().restoringWithdrawnMessageId;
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
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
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
    const view = mountRestoreFrameHarness(
      harnessProps({ handle: harness.handle }),
    );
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
    expect(restorePendingId(harness.handle)).toBe(sent.messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    await settleRestore();

    expect(restorePendingId(harness.handle)).toBeNull();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
  });

  it("(a2) keeps a stored user row across host removal mid-restore until the async restore settles", async () => {
    const harness = createHarness(CHAT_ID);
    const messageId = "message-stored-1";
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [
        storedUserMessage({
          messageId,
          content: RESTORED,
          timestamp: 1000,
          sender: { type: "user", userId: OWNER_ID },
        }),
      ],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness(
      harnessProps({ handle: harness.handle }),
    );
    expect(renderedIds(view.result.current)).toContain(messageId);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(messageId, 1, RESTORED),
      );
    });
    expect(restorePendingId(harness.handle)).toBe(messageId);
    expect(renderedIds(view.result.current)).toContain(messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    act(() => {
      emitSnapshot(harness.callbacks(), {
        chatId: CHAT_ID,
        messages: [],
        messageDelivery: withdrawnDelivery(messageId, 1, RESTORED),
      });
    });

    expect(restorePendingId(harness.handle)).toBe(messageId);
    expect(renderedIds(view.result.current)).toContain(messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);

    await settleRestore();

    expect(restorePendingId(harness.handle)).toBeNull();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).not.toContain(messageId);
  });

  it("(2) keeps the prompt rendered in a mounted DOM subscriber view past 500 ms during a slow lock grant, then settles one copy into the draft store subscriber", async () => {
    vi.useFakeTimers();

    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    render(
      <RestoreFrameView
        {...harnessProps({ handle: harness.handle })}
        address={ADDRESS}
      />,
    );
    const sent = sendOpeningPrompt(harness, RESTORED);

    const transcript = screen.getByRole("log", { name: "Transcript" });
    const composer = screen.getByRole("textbox", { name: "Composer" });
    expect(within(transcript).getByText("restored prompt")).not.toBeNull();

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });

    act(() => {
      vi.advanceTimersByTime(2500);
    });

    expect(restorePendingId(harness.handle)).toBe(sent.messageId);
    expect(within(transcript).getByText("restored prompt")).not.toBeNull();
    expect(composer.textContent).toBe("");

    await settleRestore();

    expect(restorePendingId(harness.handle)).toBeNull();
    expect(within(transcript).queryByText("restored prompt")).toBeNull();
    expect(composer.textContent).toBe("restored prompt");
    expect(restoredFrames(harness)).toHaveLength(1);
  });

  it("(3) renders without re-render loops when displayContext creates fresh closures on every render", async () => {
    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });

    const view = renderHook(
      (props: { readonly renderPass: number }) =>
        useRestoreFrameHarness(
          harnessProps({
            handle: harness.handle,
            displayContext: makeDisplayContext(() =>
              props.renderPass >= 0 ? "You" : "",
            ),
          }),
        ),
      { initialProps: { renderPass: 0 } },
    );

    view.rerender({ renderPass: 1 });
    const sent = sendOpeningPrompt(harness, RESTORED);
    view.rerender({ renderPass: 2 });
    expect(renderedIds(view.result.current)).toContain(sent.messageId);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });
    view.rerender({ renderPass: 3 });
    expect(restorePendingId(harness.handle)).toBe(sent.messageId);
    expect(renderedIds(view.result.current)).toContain(sent.messageId);

    await settleRestore();
    view.rerender({ renderPass: 4 });

    expect(restorePendingId(harness.handle)).toBeNull();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
  });

  it("(4a) holds the withdrawn row on a silent pending-image refusal even when an unrelated writer displays a save failure, then merges and drops the row once replaced with a typed draft", async () => {
    const notices = vi.spyOn(reportableToast, "reportableErrorToast");
    const unrelatedCommits = new PhoneDraftCommits(
      () => true,
      () => undefined,
    );
    try {
      unrelatedCommits.deferRecovery(() => undefined, new Set(["other-draft"]));
      const unrelatedNotice = notices.mock.calls.find(
        ([message]) => message === "Your draft hasn't been saved.",
      );
      expect(unrelatedNotice).toBeDefined();
      notices.mockClear();

      const pendingDraft = pendingInlineImageDraft();
      useComposerDraftStore
        .getState()
        .replaceDraft(ADDRESS, pendingDraft, null);
      await settleRestore();

      const harness = createHarness(CHAT_ID);
      emitSnapshot(harness.callbacks(), {
        chatId: CHAT_ID,
        messages: [],
        messageDelivery: null,
      });
      const view = mountRestoreFrameHarness(
        harnessProps({ handle: harness.handle }),
      );
      const sent = sendOpeningPrompt(harness, RESTORED);

      act(() => {
        emitMessageDeliveryChanged(
          harness.callbacks(),
          CHAT_ID,
          withdrawnDelivery(sent.messageId, 1, RESTORED),
        );
      });
      await settleRestore();

      expect(notices).not.toHaveBeenCalled();
      expect(restorePendingId(harness.handle)).toBe(sent.messageId);
      expect(renderedIds(view.result.current)).toContain(sent.messageId);
      expect(restoredFrames(harness)).toHaveLength(0);
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(pendingDraft);

      act(() => clickSaveRetry(unrelatedNotice?.[1]?.action));
      await settleRestore();

      expect(restorePendingId(harness.handle)).toBe(sent.messageId);
      expect(renderedIds(view.result.current)).toContain(sent.messageId);
      expect(restoredFrames(harness)).toHaveLength(0);

      const normalDraft = typedDraft("normal draft");
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(ADDRESS, normalDraft, null);
      });
      await settleRestore();
      await settleRestore();

      expect(restorePendingId(harness.handle)).toBeNull();
      expect(renderedIds(view.result.current)).not.toContain(sent.messageId);
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
        appendBlocks(RESTORED, normalDraft.content ?? []),
      );
      expect(restoredFrames(harness)).toHaveLength(1);
    } finally {
      unrelatedCommits.cancel();
      notices.mockRestore();
    }
  });

  it("(4b) drops the held row once a QuotaExceededError toast is shown while leaving Retry able to restore the prompt", async () => {
    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness(
      harnessProps({ handle: harness.handle }),
    );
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
      expect(restorePendingId(harness.handle)).toBe(sent.messageId);

      await settleRestore();

      expect(restorePendingId(harness.handle)).toBeNull();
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
    const view = mountRestoreFrameHarness(
      harnessProps({ handle: harness.handle }),
    );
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
    const view = mountRestoreFrameHarness(
      harnessProps({ handle: harness.handle }),
    );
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

    const view1 = mountRestoreFrameHarness(
      harnessProps({ handle: window1.handle }),
    );
    const view2 = mountRestoreFrameHarness(
      harnessProps({ handle: window2.handle }),
    );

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
    expect(restorePendingId(window1.handle)).toBe(sent.messageId);
    expect(restorePendingId(window2.handle)).toBe(sent.messageId);

    await settleRestore();

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(restoredFrames(window1)).toHaveLength(1);
    expect(restoredFrames(window2)).toHaveLength(1);
    expect(restorePendingId(window1.handle)).toBeNull();
    expect(restorePendingId(window2.handle)).toBeNull();
    expect(renderedIds(view1.result.current)).not.toContain(sent.messageId);
    expect(renderedIds(view2.result.current)).not.toContain(sent.messageId);
  });

  it("(e2) clears a delayed-target second window via the persisted restore ack without another host frame or duplicate merge", async () => {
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

    const view1 = mountRestoreFrameHarness(
      harnessProps({ handle: window1.handle }),
    );
    const view2 = mountRestoreFrameHarness(
      harnessProps({
        handle: window2.handle,
        draftTarget: targetAt(null),
      }),
    );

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

    await settleRestore();

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(restorePendingId(window1.handle)).toBeNull();
    expect(restoredFrames(window1)).toHaveLength(1);
    expect(renderedIds(view1.result.current)).not.toContain(sent.messageId);
    expect(restorePendingId(window2.handle)).toBe(sent.messageId);
    expect(renderedIds(view2.result.current)).toContain(sent.messageId);

    view2.rerender(
      harnessProps({
        handle: window2.handle,
        draftTarget: plainRestoreTarget(EPIC_ID, CHAT_ID),
      }),
    );
    await settleRestore();

    expect(
      window2.handle.store.getState().peekMessageDeliveryRestoration(),
    ).toBeNull();
    expect(restorePendingId(window2.handle)).toBeNull();
    expect(renderedIds(view2.result.current)).not.toContain(sent.messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });

  it("(5) preserves custom sender label and transcript ordering between history and queued items across mid-restore removal", async () => {
    const customSender: UserMessageSender = {
      type: "user",
      userId: "collaborator-alice",
    };
    const historyRow = storedUserMessage({
      messageId: "history-1",
      content: typedDraft("earlier message"),
      timestamp: 1000,
      sender: { type: "user", userId: OWNER_ID },
    });
    const openingRow = storedUserMessage({
      messageId: "opening-2",
      content: RESTORED,
      timestamp: 2000,
      sender: customSender,
    });
    const queuedRow = queuedUserPromptItem({
      messageId: "queued-3",
      text: "queued follow-up",
      createdAt: 3000,
    });

    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [historyRow, openingRow],
      queueItems: [queuedRow],
      messageDelivery: null,
    });

    const displayContext = makeDisplayContext((sender) =>
      sender.type === "user" && sender.userId === "collaborator-alice"
        ? "Alice"
        : "You",
    );
    const view = mountRestoreFrameHarness(
      harnessProps({
        handle: harness.handle,
        displayContext,
        steerByDefault: true,
      }),
    );

    expect(renderedIds(view.result.current)).toEqual([
      "history-1",
      "opening-2",
      "queued-3",
    ]);
    expect(view.result.current[1]?.senderLabel).toBe("Alice");

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery("opening-2", 1, RESTORED),
      );
      emitSnapshot(harness.callbacks(), {
        chatId: CHAT_ID,
        messages: [historyRow],
        queueItems: [queuedRow],
        messageDelivery: withdrawnDelivery("opening-2", 1, RESTORED),
      });
    });

    expect(restorePendingId(harness.handle)).toBe("opening-2");
    expect(renderedIds(view.result.current)).toEqual([
      "history-1",
      "opening-2",
      "queued-3",
    ]);
    expect(view.result.current[1]?.senderLabel).toBe("Alice");
    expect(view.result.current[1]?.createdAt).toBe(2000);

    await settleRestore();

    expect(restorePendingId(harness.handle)).toBeNull();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).toEqual(["history-1", "queued-3"]);
  });

  it("(6a) enforces stale-id guards on release, prevents settled replay rearming, and clears holds on supersession", async () => {
    const harness = createHarness(CHAT_ID);
    emitSnapshot(harness.callbacks(), {
      chatId: CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const view = mountRestoreFrameHarness(
      harnessProps({ handle: harness.handle }),
    );
    const sent = sendOpeningPrompt(harness, RESTORED);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });
    act(() => {
      harness.handle.store
        .getState()
        .releaseMessageDeliveryRestoreHold("stale-id");
    });

    expect(restorePendingId(harness.handle)).toBe(sent.messageId);
    expect(renderedIds(view.result.current)).toContain(sent.messageId);

    await settleRestore();
    expect(restorePendingId(harness.handle)).toBeNull();
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);

    act(() => {
      emitMessageDeliveryChanged(
        harness.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 2, RESTORED),
      );
      emitSnapshot(harness.callbacks(), {
        chatId: CHAT_ID,
        messages: [],
        messageDelivery: withdrawnDelivery(sent.messageId, 2, RESTORED),
      });
    });

    expect(restorePendingId(harness.handle)).toBeNull();
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);

    const supersedeChat = createHarness(OTHER_CHAT_ID);
    emitSnapshot(supersedeChat.callbacks(), {
      chatId: OTHER_CHAT_ID,
      messages: [],
      messageDelivery: null,
    });
    const supersedeView = mountRestoreFrameHarness(
      harnessProps({
        handle: supersedeChat.handle,
        draftTarget: targetAt(null),
      }),
    );
    const first = sendOpeningPrompt(supersedeChat, RESTORED);

    act(() => {
      emitMessageDeliveryChanged(
        supersedeChat.callbacks(),
        OTHER_CHAT_ID,
        withdrawnDelivery(first.messageId, 1, RESTORED),
      );
    });
    expect(restorePendingId(supersedeChat.handle)).toBe(first.messageId);
    expect(renderedIds(supersedeView.result.current)).toContain(
      first.messageId,
    );

    act(() => {
      emitMessageDeliveryChanged(
        supersedeChat.callbacks(),
        OTHER_CHAT_ID,
        startedDelivery(first.messageId, 2),
      );
    });
    expect(restorePendingId(supersedeChat.handle)).toBeNull();
    expect(
      supersedeChat.handle.store.getState().restoringWithdrawnOrigin,
    ).toBeNull();
    expect(renderedIds(supersedeView.result.current)).not.toContain(
      first.messageId,
    );

    const second = sendOpeningPrompt(supersedeChat, RESTORED);
    act(() => {
      emitMessageDeliveryChanged(
        supersedeChat.callbacks(),
        OTHER_CHAT_ID,
        withdrawnDelivery(second.messageId, 3, RESTORED),
      );
    });
    expect(restorePendingId(supersedeChat.handle)).toBe(second.messageId);

    act(() => {
      emitMessageDeliveryChanged(
        supersedeChat.callbacks(),
        OTHER_CHAT_ID,
        withdrawnDelivery("message-replacement", 4, typedDraft("newer prompt")),
      );
    });
    expect(restorePendingId(supersedeChat.handle)).toBe("message-replacement");
    expect(renderedIds(supersedeView.result.current)).not.toContain(
      second.messageId,
    );
    expect(renderedIds(supersedeView.result.current)).toContain(
      "message-replacement",
    );
  });

  it("(6b) scopes holds across chat switching, resumes on revisit, and clears holds on dispose", async () => {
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

    const view = mountRestoreFrameHarness(
      harnessProps({ handle: chat1.handle }),
    );
    const sent = sendOpeningPrompt(chat1, RESTORED);

    holdLock();
    act(() => {
      emitMessageDeliveryChanged(
        chat1.callbacks(),
        CHAT_ID,
        withdrawnDelivery(sent.messageId, 1, RESTORED),
      );
    });
    expect(restorePendingId(chat1.handle)).toBe(sent.messageId);
    expect(renderedIds(view.result.current)).toContain(sent.messageId);

    view.rerender(harnessProps({ handle: otherChat.handle }));
    expect(renderedIds(view.result.current)).toEqual([]);
    expect(restorePendingId(chat1.handle)).toBe(sent.messageId);

    await settleRestore();
    expect(restorePendingId(chat1.handle)).toBe(sent.messageId);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
    expect(readComposerDraftSnapshot(OTHER_ADDRESS).content).not.toEqual(
      RESTORED,
    );

    view.rerender(harnessProps({ handle: chat1.handle }));
    await settleRestore();

    expect(restorePendingId(chat1.handle)).toBeNull();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(renderedIds(view.result.current)).not.toContain(sent.messageId);

    const closingChat = createHarness("closing-chat");
    emitSnapshot(closingChat.callbacks(), {
      chatId: "closing-chat",
      messages: [],
      messageDelivery: null,
    });
    mountRestoreFrameHarness(
      harnessProps({
        handle: closingChat.handle,
        draftTarget: targetAt(null),
      }),
    );
    const closingSent = sendOpeningPrompt(closingChat, RESTORED);
    act(() => {
      emitMessageDeliveryChanged(
        closingChat.callbacks(),
        "closing-chat",
        withdrawnDelivery(closingSent.messageId, 1, RESTORED),
      );
    });
    expect(restorePendingId(closingChat.handle)).toBe(closingSent.messageId);

    act(() => {
      closingChat.handle.dispose();
    });
    expect(restorePendingId(closingChat.handle)).toBeNull();
    expect(
      closingChat.handle.store.getState().restoringWithdrawnOrigin,
    ).toBeNull();
  });
});
