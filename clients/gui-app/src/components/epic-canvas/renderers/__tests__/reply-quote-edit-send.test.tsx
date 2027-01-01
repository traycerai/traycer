import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { RenderHookResult } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  ChatMessageEditing,
  ChatMessageUserActions,
} from "@/components/chat/chat-message";
import type {
  ChatRunSettings,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { ChatComposerAttachmentsStrip } from "@/components/chat/composer/chat-composer-attachments-strip";
import { useChatQueueActions } from "@/components/epic-canvas/renderers/use-chat-queue-actions";
import type { ChatQueueActionsInput } from "@/components/epic-canvas/renderers/use-chat-queue-actions";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatMessageActionsInput } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { InlineEditState } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatTileUiAction } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatMessageActionsResult } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { QueueEditReplyQuoteContext } from "@/components/courier/use-reply-quote-edit";
import * as replyQuoteHelpers from "@/components/courier/courier-reply-quote";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { fakeChatActions } from "./use-chat-message-actions-fixtures";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

const uploadMocks = vi.hoisted(() => ({
  resolve:
    vi.fn<(hash: string, target: unknown) => Promise<Uint8Array | null>>(),
}));
vi.mock("@/lib/drafts/resolve-draft-image-bytes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/drafts/resolve-draft-image-bytes")
    >();
  return { ...actual, resolveDraftImageBytes: uploadMocks.resolve };
});
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => [],
}));
vi.mock("@/hooks/composer/use-typed-paths-reach", () => ({
  useTypedPathsReach: () => () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve(paths),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/use-write-press", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/use-write-press")>();
  return {
    ...actual,
    useWritePress: () => () => ({
      signIn: null,
      notice: () => undefined,
      legs: {
        send: <T,>(run: () => Promise<T>) => run(),
        mayHaveSent: () => false,
      },
    }),
  };
});

vi.mock("@/hooks/composer/use-landing-image-fetcher", () => ({
  useLandingImageFetcher: () => ({
    scopeKey: "landing",
    fetch: () => Promise.resolve(null),
  }),
}));
vi.mock("@/lib/attachments/use-chat-image-fetcher", () => ({
  useChatImageFetcher: () => ({
    scopeKey: "chat",
    fetch: () => Promise.resolve(null),
  }),
}));
vi.mock("@/hooks/composer/use-mention-names-in-text", () => ({
  useMentionNamesInText: (text: string) => text,
}));
vi.mock("@/components/courier/use-courier-quote-color", () => ({
  useCourierQuoteColor: () => "currentColor",
}));
vi.mock("@/components/courier/courier-reply-bar", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/courier/courier-reply-bar")
    >();
  return {
    ...actual,
    CourierReplyBar: () => <div data-testid="courier-reply-bar" />,
  };
});

const settings: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};
const quoteNode: JsonContent = {
  type: "blockquote",
  attrs: { courierReplyTo: { kind: "block", blockId: "block-1" } },
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Build bot", marks: [{ type: "bold" }] }],
    },
    { type: "paragraph", content: [{ type: "text", text: "quoted line" }] },
  ],
};
const ownContent: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "own words" }] },
  ],
};
const replyContent: JsonContent = {
  type: "doc",
  content: [quoteNode, ...(ownContent.content ?? [])],
};
const item: OpenChatQueuedPromptItem = {
  kind: "prompt",
  queueItemId: "queue-1",
  messageId: "message-1",
  message: { kind: "user", content: replyContent, browserAnnotations: [] },
  sender: { type: "user", userId: "user-1" },
  settings,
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

function ReplyEditNameHarness({
  skin,
  content,
}: {
  skin: boolean;
  content: JsonContent;
}) {
  const message: ChatMessageModel = {
    ...makeMessageAt(20, "user", 1),
    content: "own words",
    structuredContent: content,
    persistentMessageId: "message-1",
    senderLabel: "You",
  };
  const editing: ChatMessageEditing = {
    isActive: true,
    initialContent: content,
    currentContent: content,
    pending: false,
    canSubmit: true,
    slashProviderId: "codex",
    slashProfileId: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    currentEpicId: "epic-1",
    currentChatId: "chat-1",
    clearsLaterMessages: false,
    comments: null,
    losesComments: false,
    onKeepComments: () => undefined,
    onSnapshot: () => undefined,
    onSubmit: () => undefined,
    onCancel: () => undefined,
  };
  const actions: ChatMessageUserActions = {
    type: "user",
    deliveryPhase: null,
    enabled: true,
    confirmingDelete: false,
    editing,
    onEdit: () => undefined,
    onDeleteRequest: () => undefined,
    onDeleteConfirm: () => undefined,
    onDeleteCancel: () => undefined,
  };
  const body = <UserMessageBody message={message} actions={actions} />;
  return (
    <ChatExpansionTestProviders tileInstanceId="reply-edit-name-test">
      <TabHostProvider hostId="host-1">
        <TooltipProvider>
          {skin ? <CourierSkinContext value>{body}</CourierSkinContext> : body}
        </TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>
  );
}

function queueInput(
  overrides: Partial<ChatQueueActionsInput>,
): ChatQueueActionsInput {
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-1",
    epicId: "epic-1",
    chatId: "chat-1",
    userId: "user-1",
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
  });
  return {
    chatActions: fakeChatActions(() => null),
    handle,
    nodeId: "chat-1",
    tileInstanceId: "tile-1",
    replaceDraftContent: () => undefined,
    clearDraftContent: () => undefined,
    currentComposerSettings: settings,
    nextStepSettings: settings,
    currentEpicId: "epic-1",
    editingQueueItemId: null,
    activeEditingQueueItemId: null,
    dispatchUi: () => undefined,
    setEpicRunSettings: () => undefined,
    settingsWrites: {
      persist: () => Promise.resolve(),
      changeAccount: () => Promise.resolve(true),
      accountChangeRefusal: () => null,
    },
    onEditedRowLeftQueue: () => undefined,
    personWriteRefusal: () => null,
    sendWaitsRefusal: () => null,
    ...overrides,
  };
}

const imageHash = "b".repeat(64);
const imageNode: JsonContent = {
  type: "imageAttachment",
  attrs: {
    id: "added-image",
    fileName: "added.png",
    mimeType: "image/png",
    size: 4,
    hash: imageHash,
  },
};
const emptyOwn: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};
const emptyReply: JsonContent = {
  type: "doc",
  content: [quoteNode, ...(emptyOwn.content ?? [])],
};

function inlineState(overrides: Partial<InlineEditState>): InlineEditState {
  const originalMessage: ChatMessageModel = {
    ...makeMessageAt(1, "user", 1),
    content: "own words",
    structuredContent: replyContent,
    persistentMessageId: "message-1",
    senderLabel: "You",
  };
  return {
    sessionId: "edit-session-1",
    targetMessageId: "message-1",
    originalMessage,
    initialContent: replyContent,
    currentContent: replyContent,
    revision: 0,
    dirty: true,
    comments: null,
    pendingClientActionId: null,
    pendingMessageId: null,
    ...overrides,
  };
}

function actionInput(
  overrides: Partial<ChatMessageActionsInput>,
): ChatMessageActionsInput {
  return {
    dispatchUi: () => undefined,
    activeInlineEdit: null,
    canModifyMessages: true,
    sendWaits: false,
    sendWaitsRefusal: () => null,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: false,
    editCommentsSupported: null,
    currentComposerSettings: settings,
    editSettings: settings,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: "epic-1",
    node: { id: "chat-1", instanceId: "tile-1", name: "Chat" },
    chatTitle: null,
    forkParent: { kind: "known", parentId: null },
    messages: [],
    events: [],
    transcriptWindow: null,
    profile: {
      userId: "user-1",
      userName: "Test",
      email: "test@example.invalid",
    },
    chatActions: fakeChatActions(() => null),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: () => undefined,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    supplyFiles: supplyWithNoComputer,
    getDraftBlobBridgeSupported: () => false,
    ...overrides,
  };
}

const hostWrapper = ({ children }: { children: ReactNode }) => (
  <TabHostProvider hostId="host-1">{children}</TabHostProvider>
);

function openMessageActions(
  edit: InlineEditState,
  onEdit: ChatActions["editUserMessage"],
) {
  return renderHook(
    () =>
      useChatMessageActions(
        actionInput({
          activeInlineEdit: edit,
          chatActions: fakeChatActions(onEdit),
        }),
      ),
    { wrapper: hostWrapper },
  );
}

function snapshotOwnContent(
  result: RenderHookResult<ChatMessageActionsResult, unknown>["result"],
  message: ChatMessageModel,
  content: JsonContent,
): void {
  const actions = result.current.messageActionsFor(message);
  if (actions?.type !== "user" || actions.editing === null) {
    throw new Error("inline edit actions are unavailable");
  }
  actions.editing.onSnapshot(content, { from: 0, to: 0 });
}

beforeEach(() => {
  uploadMocks.resolve.mockReset();
  uploadMocks.resolve.mockResolvedValue(null);
  useAuthStore.setState({
    profile: {
      userId: "user-1",
      userName: "Test",
      email: "test@example.invalid",
    },
    contextMetadata: { userId: "user-1", username: "test" },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ profile: null, contextMetadata: null });
  resetDraftBlobTransportForTests();
});

describe("reply quote edit lifecycle", () => {
  it("names the inline reply editor in Courier and Detailed view", () => {
    for (const skin of [true, false]) {
      render(<ReplyEditNameHarness skin={skin} content={replyContent} />);
      expect(
        screen.getByRole("textbox", { name: "Edit reply to Build bot" }),
      ).toBeTruthy();
      cleanup();
    }
    render(<ReplyEditNameHarness skin={false} content={ownContent} />);
    expect(screen.getByRole("textbox", { name: "Edit message" })).toBeTruthy();
  });

  it("loads only own content and begins queue edit with the stored quote", () => {
    const replaced = vi.fn<ChatQueueActionsInput["replaceDraftContent"]>();
    const dispatched = vi.fn<(action: ChatTileUiAction) => void>();
    const { result } = renderHook(() =>
      useChatQueueActions(
        queueInput({
          replaceDraftContent: replaced,
          dispatchUi: dispatched,
        }),
      ),
    );
    act(() => result.current.editQueuedItem(item));
    const replaceCall = replaced.mock.calls.at(0);
    if (replaceCall === undefined)
      throw new Error("queue edit did not replace the draft");
    expect(replaceCall[1]).toEqual(ownContent);
    const dispatchCall = dispatched.mock.calls.at(0);
    if (dispatchCall === undefined)
      throw new Error("queue edit action was not dispatched");
    const [action] = dispatchCall;
    expect(action).toMatchObject({
      type: "beginQueueEdit",
      replyQuote: { node: quoteNode },
    });
    if (action.type !== "beginQueueEdit")
      throw new Error("queue edit action was not dispatched");
    expect(JSON.stringify(action.replyQuote?.node)).toBe(
      JSON.stringify(quoteNode),
    );
  });

  it("leaves plain and unmarked queued messages whole", () => {
    const plain = {
      ...item,
      message: { ...item.message, content: ownContent },
    };
    const unmarked = {
      ...item,
      message: {
        ...item.message,
        content: {
          ...replyContent,
          content: [
            { ...quoteNode, attrs: undefined },
            ...(ownContent.content ?? []),
          ],
        },
      },
    };
    for (const queued of [plain, unmarked]) {
      const replaced = vi.fn<ChatQueueActionsInput["replaceDraftContent"]>();
      const dispatched = vi.fn<(action: ChatTileUiAction) => void>();
      const { result } = renderHook(() =>
        useChatQueueActions(
          queueInput({ replaceDraftContent: replaced, dispatchUi: dispatched }),
        ),
      );
      act(() => result.current.editQueuedItem(queued));
      const replaceCall = replaced.mock.calls.at(0);
      if (replaceCall === undefined)
        throw new Error("queue edit did not replace the draft");
      expect(replaceCall[1]).toEqual(queued.message.content);
      const dispatchCall = dispatched.mock.calls.at(0);
      if (dispatchCall === undefined)
        throw new Error("queue edit action was not dispatched");
      const [action] = dispatchCall;
      expect(action.type).toBe("beginQueueEdit");
      if (action.type !== "beginQueueEdit")
        throw new Error("queue edit action was not dispatched");
      expect(action.replyQuote ?? null).toBeNull();
    }
  });

  it("stores the quote at queue edit begin and clears it at end", () => {
    const held = replyQuoteHelpers.heldReplyQuoteOf(replyContent);
    if (held === null)
      throw new Error("reply quote fixture was not recognized");
    const begun = chatTileUiReducer(createInitialChatTileUiState(), {
      type: "beginQueueEdit",
      queueItemId: "queue-1",
      sessionId: "session-1",
      replyQuote: held,
    });
    expect(JSON.stringify(begun.queueEditReplyQuote?.node)).toBe(
      JSON.stringify(quoteNode),
    );
    expect(
      chatTileUiReducer(begun, { type: "endQueueEdit" }).queueEditReplyQuote,
    ).toBeNull();
  });

  it("shows the held quote card only for an active queued edit", () => {
    const held = replyQuoteHelpers.heldReplyQuoteOf(replyContent);
    if (held === null)
      throw new Error("reply quote fixture was not recognized");
    const props = {
      content: ownContent,
      draftAddress: null,
      hostId: null,
      onCancelQueueEdit: null,
      queueEditNote: null,
      onRemoveImage: () => undefined,
      onReplaceContent: () => undefined,
      locked: false,
      edited: null,
    };
    render(
      <QueueEditReplyQuoteContext value={held.quote}>
        <ChatComposerAttachmentsStrip {...props} editingQueueItemId="queue-1" />
      </QueueEditReplyQuoteContext>,
    );
    expect(screen.getByTestId("reply-quote-edit-card")).toBeTruthy();
    expect(screen.queryByTestId("courier-reply-bar")).toBeNull();
    cleanup();
    render(
      <QueueEditReplyQuoteContext value={held.quote}>
        <ChatComposerAttachmentsStrip {...props} editingQueueItemId={null} />
      </QueueEditReplyQuoteContext>,
    );
    expect(screen.queryByTestId("reply-quote-edit-card")).toBeNull();
  });

  it("reattaches exactly one stored quote to saved own content", () => {
    const held = replyQuoteHelpers.heldReplyQuoteOf(replyContent);
    if (held === null)
      throw new Error("reply quote fixture was not recognized");
    const editedOwn: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "changed words" }],
        },
      ],
    };
    const saved = replyQuoteHelpers.withHeldReplyQuote(held, editedOwn);
    expect(JSON.stringify(saved.content?.[0])).toBe(JSON.stringify(quoteNode));
    expect(
      saved.content?.filter(
        (node) => JSON.stringify(node) === JSON.stringify(quoteNode),
      ),
    ).toHaveLength(1);
    expect(saved.content?.slice(1)).toEqual(editedOwn.content);
    expect(
      replyQuoteHelpers.editOwnContent(replyContent, replyContent),
    ).toEqual(ownContent);
  });

  it("sends an inline reply with one stored quote, including after reopening", () => {
    let previousContent = replyContent;
    for (const sessionId of ["edit-session-1", "edit-session-2"]) {
      const send = vi.fn<ChatActions["editUserMessage"]>(() => ({
        clientActionId: `action-${sessionId}`,
        messageId: "message-1",
      }));
      const original = inlineState({}).originalMessage;
      const edit = inlineState({
        sessionId,
        initialContent: previousContent,
        currentContent: previousContent,
        originalMessage: { ...original, structuredContent: previousContent },
      });
      const { result } = openMessageActions(edit, send);
      const changedOwn: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: `edited ${sessionId}` }],
          },
        ],
      };
      act(() =>
        snapshotOwnContent(result, edit.originalMessage, {
          type: "doc",
          content: [quoteNode, ...(changedOwn.content ?? [])],
        }),
      );
      act(() => result.current.revertOnEdit.onDontRevert());
      expect(send).toHaveBeenCalledTimes(1);
      const sentCall = send.mock.calls.at(0);
      if (sentCall === undefined)
        throw new Error("inline edit did not submit content");
      const saved = sentCall[0].content;
      expect(JSON.stringify(saved.content?.[0])).toBe(
        JSON.stringify(quoteNode),
      );
      expect(
        saved.content?.filter(
          (node: JsonContent) =>
            JSON.stringify(node) === JSON.stringify(quoteNode),
        ),
      ).toHaveLength(1);
      expect(saved.content?.slice(1)).toEqual(changedOwn.content);
      expect(replyQuoteHelpers.editOwnContent(saved, saved)).toEqual(
        changedOwn,
      );
      previousContent = saved;
      cleanup();
    }
  });

  it("does not send a reply emptied while its new image is uploading", async () => {
    const upload: { release: ((bytes: Uint8Array) => void) | null } = {
      release: null,
    };
    uploadMocks.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          upload.release = resolve;
        }),
    );
    const send = vi.fn<ChatActions["editUserMessage"]>(() => ({
      clientActionId: "action-1",
      messageId: "message-1",
    }));
    const edit = inlineState({
      currentContent: { type: "doc", content: [quoteNode, imageNode] },
    });
    const { result } = openMessageActions(edit, send);
    act(() => result.current.revertOnEdit.onDontRevert());
    await waitFor(() => expect(upload.release).not.toBeNull());
    act(() => snapshotOwnContent(result, edit.originalMessage, emptyReply));
    const finish = upload.release;
    if (finish === null) throw new Error("image upload did not start");
    await act(async () => {
      finish(new Uint8Array([1, 2, 3, 4]));
      await Promise.resolve();
    });
    expect(send).not.toHaveBeenCalled();
    const actions = result.current.messageActionsFor(edit.originalMessage);
    expect(actions?.type === "user" && actions.editing !== null).toBe(true);
  });

  it("still sends an image-only reply when the image remains in the edit", async () => {
    uploadMocks.resolve.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const send = vi.fn<ChatActions["editUserMessage"]>(() => ({
      clientActionId: "action-image",
      messageId: "message-1",
    }));
    const edit = inlineState({
      currentContent: { type: "doc", content: [quoteNode, imageNode] },
    });
    const { result } = openMessageActions(edit, send);
    act(() => result.current.revertOnEdit.onDontRevert());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it("does not send a plain edit emptied while its image is uploading", async () => {
    const upload: { release: ((bytes: Uint8Array) => void) | null } = {
      release: null,
    };
    uploadMocks.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          upload.release = resolve;
        }),
    );
    const plain: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "original" }] },
      ],
    };
    const original = inlineState({}).originalMessage;
    const edit = inlineState({
      initialContent: plain,
      currentContent: { type: "doc", content: [imageNode] },
      originalMessage: {
        ...original,
        content: "original",
        structuredContent: plain,
      },
    });
    const send = vi.fn<ChatActions["editUserMessage"]>(() => ({
      clientActionId: "action-plain",
      messageId: "message-1",
    }));
    const { result } = openMessageActions(edit, send);
    act(() => result.current.revertOnEdit.onDontRevert());
    await waitFor(() => expect(upload.release).not.toBeNull());
    act(() => snapshotOwnContent(result, edit.originalMessage, emptyOwn));
    const finish = upload.release;
    if (finish === null) throw new Error("image upload did not start");
    await act(async () => {
      finish(new Uint8Array([1, 2, 3, 4]));
      await Promise.resolve();
    });
    expect(send).not.toHaveBeenCalled();
  });
});
