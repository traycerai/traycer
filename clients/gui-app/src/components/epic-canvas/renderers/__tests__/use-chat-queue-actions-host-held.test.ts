/**
 * `use-chat-queue-actions.ts`'s custody-seeding half: `editQueuedItem` puts a
 * re-opened queued prompt's image hashes into the host-held set (against the
 * REAL `host-held-image-hashes` module - not mocked) so
 * submit's byte resolver never re-inlines megabytes the host already holds.
 * `restoreQueuedEditDraft` (reachable via `cancelQueueEditMode`) is the other
 * half: it must clear that claim when the queue-edit is abandoned.
 */
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";

import {
  useChatQueueActions,
  type ChatQueueActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-queue-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  __resetHostHeldImageHashesForTests,
  hostHeldImageHashes,
} from "@/lib/composer/host-held-image-hashes";
import { __resetComposerContentImageRootsForTests } from "@/lib/composer/composer-content-image-roots";
import { contentWithRequests } from "@/lib/factory-dashboard/__tests__/dashboard-request-content";
import {
  EMPTIED_DRAFT_SETTLE_MS,
  REMOVED_REQUEST_SETTLE_MS,
  watchRemovedRequests,
} from "@/lib/factory-dashboard/drafted-requests";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
// Side-effect only: registers the composer-draft-row root source the real
// app always has loaded by the time a chat tile runs. Without it this
// file's isolated module graph has no reader for the RESTORED row, and the
// "custody transfers to the row" assertion would fail for a reason that
// has nothing to do with `use-chat-queue-actions.ts`.
import "@/lib/drafts/draft-mirror-coordinator";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";

const NODE_ID = "chat-queue-1";
const IMAGE_HASH = "a".repeat(64);
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

function docWithImageHash(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          size: 128,
          hash,
        },
      },
    ],
  };
}

function queuedPromptItem(
  delivery: "same_turn" | "next_turn",
  content: JsonContent,
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: "queue-1",
    messageId: "message-1",
    message: { kind: "user", content, browserAnnotations: [] },
    sender: { type: "user", userId: "user-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery,
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function fakeChatActions(overrides: Partial<ChatActions>): ChatActions {
  return {
    sendMessage: () => null,
    deleteMessageSuffix: () => null,
    editUserMessage: () => null,
    revertFileChanges: () => null,
    stopTurn: () => null,
    stopBackgroundItem: () => null,
    stopAllBackgroundItems: () => null,
    stopBackgroundSession: () => null,
    pauseQueue: () => null,
    resumeQueue: () => null,
    queueEdit: () => null,
    queueSettingsUpdate: () => null,
    submitQueueEdit: () => null,
    checkSendDelivery: () => undefined,
    restampQueuedItemSettings: () => undefined,
    updateActivePermissionMode: () => null,
    updateActiveProfile: () => null,
    queueCancel: () => "action-1",
    queueReorder: () => null,
    queueSteerNow: () => null,
    queueAbortSteer: () => null,
    approvalDecision: () => null,
    fileEditApprovalDecision: () => null,
    restoreCheckpoint: () => null,
    interviewAnswer: () => null,
    interviewSkip: () => null,
    interviewDeliveryRetry: () => null,
    ackFailedSendRestoration: () => undefined,
    ackAcceptedAction: () => undefined,
    takeSetupFailedRestoration: () => null,
    messageDeliveryRestored: () => null,
    ...overrides,
  };
}

function createHandle() {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: "epic-1",
    chatId: NODE_ID,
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
}

function baseInput(
  overrides: Partial<ChatQueueActionsInput>,
): ChatQueueActionsInput {
  return {
    chatActions: fakeChatActions({}),
    handle: overrides.handle ?? createHandle(),
    nodeId: NODE_ID,
    tileInstanceId: `${NODE_ID}-instance`,
    replaceDraftContent: () => undefined,
    clearDraftContent: () => undefined,
    currentComposerSettings: SETTINGS,
    // The same tuple as the raw one on purpose: these cases ask where a queue
    // action is ROUTED, never what permission mode it carries, and the clamp
    // that makes the two diverge is asserted in `chat-tile.test.tsx`.
    nextStepSettings: SETTINGS,
    currentEpicId: "epic-1",
    editingQueueItemId: null,
    activeEditingQueueItemId: null,
    dispatchUi: () => undefined,
    setEpicRunSettings: () => undefined,
    persistChatRunSettings: () => undefined,
    onEditedRowLeftQueue: () => undefined,
    personWriteRefusal: () => null,
    sendWaitsRefusal: () => null,
    ...overrides,
  };
}

beforeEach(() => {
  __resetHostHeldImageHashesForTests();
  __resetComposerContentImageRootsForTests();
});

afterEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
  __resetComposerContentImageRootsForTests();
});

describe("editQueuedItem seeds host-held custody", () => {
  it("same_turn branch: the queued prompt's image hash becomes host-held", () => {
    const item = queuedPromptItem("same_turn", docWithImageHash(IMAGE_HASH));
    const { result } = renderHook(() => useChatQueueActions(baseInput({})));

    result.current.editQueuedItem(item);

    expect(hostHeldImageHashes(NODE_ID, null).has(IMAGE_HASH)).toBe(true);
  });

  it("ordinary (next_turn) branch: the queued prompt's image hash becomes host-held", () => {
    const item = queuedPromptItem("next_turn", docWithImageHash(IMAGE_HASH));
    const { result } = renderHook(() => useChatQueueActions(baseInput({})));

    result.current.editQueuedItem(item);

    expect(hostHeldImageHashes(NODE_ID, null).has(IMAGE_HASH)).toBe(true);
  });

  it("a non-sha256 hash attr is not recorded as host-held", () => {
    const item = queuedPromptItem(
      "next_turn",
      docWithImageHash("not-a-real-sha256-hash"),
    );
    const { result } = renderHook(() => useChatQueueActions(baseInput({})));

    result.current.editQueuedItem(item);

    expect(hostHeldImageHashes(NODE_ID, null).size).toBe(0);
  });

  it("cancelQueueEditMode (restoreQueuedEditDraft) clears the host-held claim", () => {
    const item = queuedPromptItem("next_turn", docWithImageHash(IMAGE_HASH));
    const { result } = renderHook(() => useChatQueueActions(baseInput({})));

    result.current.editQueuedItem(item);
    expect(hostHeldImageHashes(NODE_ID, null).has(IMAGE_HASH)).toBe(true);

    result.current.cancelQueueEditMode();

    expect(hostHeldImageHashes(NODE_ID, null).size).toBe(0);
  });
});

describe("Move identity follows real composer transactions", () => {
  afterEach(cleanup);

  async function mountQueueEditor(initialDraft: JsonContent) {
    const address = epic1Chat(NODE_ID);
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const cancel = vi.fn(() => "cancel-request");
    const handle = createHandle();
    const pickerStore = createComposerPickerStore();
    useComposerDraftStore.getState().replaceDraft(address, initialDraft, null);
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          handle,
          chatActions: fakeChatActions({ queueCancel: cancel }),
          replaceDraftContent: (target, content, selection) => {
            useComposerDraftStore
              .getState()
              .replaceDraft(target, content, selection);
            handleRef.current?.syncContent(content, selection);
          },
        }),
      ),
    );
    render(
      createElement(ComposerPromptEditor, {
        ref: (editorHandle: ComposerPromptEditorHandle | null) => {
          handleRef.current = editorHandle;
        },
        initialContent: initialDraft,
        initialSelection: null,
        pickerStore,
        placeholder: "Message",
        editorClassName: undefined,
        isActive: false,
        disabled: false,
        slashProviderId: "claude",
        hasPastedImageBytes: null,
        ingestPastedComposerImages: null,
        stabilizeImageAttachmentCaret: false,
        onDocumentChange: (content, selection) => {
          useComposerDraftStore
            .getState()
            .setSnapshot(address, content, selection);
        },
        onSelectionChange: () => undefined,
        onSubmit: () => undefined,
        onPaste: () => undefined,
        onDragOver: () => undefined,
        onDrop: () => undefined,
        onKeyDown: undefined,
        onFocus: () => undefined,
        onBlur: () => undefined,
        onEditorReady: null,
      }),
    );
    await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));
    if (handleRef.current === null)
      throw new Error("expected the composer to be mounted");
    return {
      handle: handleRef.current,
      actions: result.current,
      cancel,
      editable: screen.getByTestId("composer-editor"),
    };
  }

  function moveItemWithText(
    queueItemId: string,
    messageId: string,
    text: string,
  ): ChatQueuedPromptItem {
    return {
      ...queuedPromptItem("same_turn", {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      }),
      queueItemId,
      messageId,
    };
  }

  function paragraphPosition(
    editor: Editor,
    text: string,
  ): { readonly start: number; readonly nodeSize: number } {
    let start = 0;
    for (let index = 0; index < editor.state.doc.childCount; index += 1) {
      const node = editor.state.doc.child(index);
      if (node.textContent === text) return { start, nodeSize: node.nodeSize };
      start += node.nodeSize;
    }
    throw new Error(`expected paragraph ${text}`);
  }

  function documentWithLines(...lines: string[]): JsonContent {
    return {
      type: "doc",
      content: lines.map((text) =>
        text.length === 0
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text }] },
      ),
    };
  }

  async function moveAThenB() {
    const mounted = await mountQueueEditor(documentWithLines("draft"));
    act(() => {
      mounted.actions.editQueuedItem(
        moveItemWithText("queue-A", "message-A", "A"),
      );
      mounted.actions.editQueuedItem(
        moveItemWithText("queue-B", "message-B", "B"),
      );
    });
    return mounted;
  }

  it("keeps Move A after Shift+Enter splits the blank separator above it", async () => {
    const { handle, actions, cancel, editable } = await moveAThenB();
    const editor = editorOf(editable);
    expect(handle.getJSON()).toEqual(
      documentWithLines("B", "", "A", "", "draft"),
    );

    act(() => {
      editor.commands.setTextSelection(4);
      editable.focus();
      fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });
    });
    const afterSplit = handle.getJSON();
    expect(afterSplit).toEqual(
      documentWithLines("B", "", "", "A", "", "draft"),
    );

    act(() =>
      actions.editQueuedItem(moveItemWithText("queue-A", "message-A", "A")),
    );

    expect(cancel).toHaveBeenCalledTimes(3);
    expect(handle.getJSON()).toEqual(afterSplit);
  });

  it("keeps Move A after a pasted paragraph is inserted above its block", async () => {
    const { handle, actions, cancel, editable } = await moveAThenB();
    const editor = editorOf(editable);
    const a = paragraphPosition(editor, "A");
    class PasteEvent extends Event {
      readonly clipboardData = null;
    }
    vi.stubGlobal("ClipboardEvent", PasteEvent);
    try {
      act(() => {
        editor.commands.setTextSelection(a.start + 1);
        editor.view.pasteHTML("<p>pasted line</p><p></p>");
      });
    } finally {
      vi.unstubAllGlobals();
    }
    const afterPaste = handle.getJSON();
    expect(afterPaste).toEqual(
      documentWithLines("B", "", "pasted line", "A", "", "draft"),
    );

    act(() =>
      actions.editQueuedItem(moveItemWithText("queue-A", "message-A", "A")),
    );

    expect(cancel).toHaveBeenCalledTimes(3);
    expect(handle.getJSON()).toEqual(afterPaste);
  });

  it("keeps Move A after deleting the line immediately above it", async () => {
    const { handle, actions, cancel, editable } = await moveAThenB();
    const editor = editorOf(editable);
    const b = paragraphPosition(editor, "B");
    act(() => {
      editor.commands.deleteRange({ from: b.start, to: b.start + b.nodeSize });
    });
    const afterDelete = handle.getJSON();
    expect(afterDelete).toEqual(documentWithLines("", "A", "", "draft"));

    act(() =>
      actions.editQueuedItem(moveItemWithText("queue-A", "message-A", "A")),
    );

    expect(cancel).toHaveBeenCalledTimes(3);
    expect(handle.getJSON()).toEqual(afterDelete);
  });
});

describe("retrying Move on the same queued row", () => {
  function moveItem(
    queueItemId: string,
    messageId: string,
    text: string,
  ): ChatQueuedPromptItem {
    return {
      ...queuedPromptItem("same_turn", {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      }),
      queueItemId,
      messageId,
    };
  }

  it("keeps one inserted copy when the exact top block is still intact", () => {
    const movedContent: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "move me" }] },
      ],
    };
    const address = epic1Chat(NODE_ID);
    useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "existing words" }],
          },
        ],
      },
      null,
    );
    const item = queuedPromptItem("same_turn", movedContent);
    const replaceDraftContent = vi.fn(
      (target: ChatDraftAddress, content: JsonContent) => {
        useComposerDraftStore.getState().replaceDraft(target, content, null);
      },
    );
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          replaceDraftContent,
          chatActions: fakeChatActions({ queueCancel: () => "cancel-request" }),
        }),
      ),
    );

    result.current.editQueuedItem(item);
    result.current.editQueuedItem(item);

    expect(replaceDraftContent).toHaveBeenCalledTimes(1);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "move me" }] },
        { type: "paragraph" },
        {
          type: "paragraph",
          content: [{ type: "text", text: "existing words" }],
        },
      ],
    });
  });

  it("inserts again when the previously inserted top block was edited", () => {
    const item = queuedPromptItem("same_turn", {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "move me" }] },
      ],
    });
    const address = epic1Chat(NODE_ID);
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          replaceDraftContent: (target, content) =>
            useComposerDraftStore
              .getState()
              .replaceDraft(target, content, null),
        }),
      ),
    );

    result.current.editQueuedItem(item);
    useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "edited moved text" }],
          },
        ],
      },
      null,
    );
    result.current.editQueuedItem(item);

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "move me" }] },
        { type: "paragraph" },
        {
          type: "paragraph",
          content: [{ type: "text", text: "edited moved text" }],
        },
      ],
    });
  });

  it("preserves two different moved rows in order", () => {
    const address = epic1Chat(NODE_ID);
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          replaceDraftContent: (target, content) =>
            useComposerDraftStore
              .getState()
              .replaceDraft(target, content, null),
        }),
      ),
    );
    const first = queuedPromptItem("same_turn", {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "first move" }] },
      ],
    });
    const second = {
      ...queuedPromptItem("same_turn", {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "second move" }],
          },
        ],
      }),
      queueItemId: "queue-2",
      messageId: "message-2",
    };

    result.current.editQueuedItem(first);
    result.current.editQueuedItem(second);

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "second move" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "first move" }] },
      ],
    });
  });

  it("recognizes Move A after editing another row and cancelling back to A plus the draft", () => {
    const address = epic1Chat(NODE_ID);
    const startingDraft: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "draft" }] },
      ],
    };
    useComposerDraftStore.getState().replaceDraft(address, startingDraft, null);
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          replaceDraftContent: (target, content, selection) =>
            useComposerDraftStore
              .getState()
              .replaceDraft(target, content, selection),
        }),
      ),
    );
    const moveA = moveItem("queue-A", "message-A", "A");

    result.current.editQueuedItem(moveA);
    result.current.editQueuedItem({
      ...moveItem("queue-B", "message-B", "B"),
      delivery: "next_turn",
    });
    result.current.cancelQueueEditMode();
    result.current.editQueuedItem(moveA);

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "A" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "draft" }] },
      ],
    });
  });

  it("does not forget Move A after moving B, even when both rows have identical text", () => {
    const address = epic1Chat(NODE_ID);
    useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "draft" }] },
        ],
      },
      null,
    );
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          replaceDraftContent: (target, content, selection) =>
            useComposerDraftStore
              .getState()
              .replaceDraft(target, content, selection),
        }),
      ),
    );
    const moveA = moveItem("queue-A", "message-A", "same words");
    const moveB = moveItem("queue-B", "message-B", "same words");

    result.current.editQueuedItem(moveA);
    result.current.editQueuedItem(moveB);
    result.current.editQueuedItem(moveA);

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "same words" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "same words" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "draft" }] },
      ],
    });
  });

  it("keeps the Move A claim when only its separator was edited and still requests cancellation again", () => {
    const address = epic1Chat(NODE_ID);
    useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "draft" }] },
        ],
      },
      null,
    );
    const cancel = vi.fn(() => "cancel-request");
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          replaceDraftContent: (target, content, selection) =>
            useComposerDraftStore
              .getState()
              .replaceDraft(target, content, selection),
          chatActions: fakeChatActions({ queueCancel: cancel }),
        }),
      ),
    );
    const moveA = moveItem("queue-A", "message-A", "A");

    result.current.editQueuedItem(moveA);
    useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "A" }] },
          {
            type: "paragraph",
            content: [{ type: "text", text: "separator note" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "draft" }] },
        ],
      },
      null,
    );
    result.current.editQueuedItem(moveA);

    expect(cancel.mock.calls).toEqual([["queue-A"], ["queue-A"]]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "A" }] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "separator note" }],
        },
        { type: "paragraph", content: [{ type: "text", text: "draft" }] },
      ],
    });
  });
});

it("a draft a queue edit has set aside still holds its dashboard request, until the edit's tile is gone", () => {
  vi.useFakeTimers();
  const drafts = useComposerDraftStore.getState();
  drafts.replaceDraft(
    epic1Chat(NODE_ID),
    contentWithRequests(["request-1"]),
    null,
  );
  const removed = vi.fn(() => Promise.resolve("settled" as const));
  const stop = watchRemovedRequests("epic-1", removed);
  const { result, unmount } = renderHook(() =>
    useChatQueueActions(
      baseInput({ replaceDraftContent: drafts.replaceDraft }),
    ),
  );

  result.current.editQueuedItem(
    queuedPromptItem("next_turn", docWithImageHash(IMAGE_HASH)),
  );
  vi.advanceTimersByTime(EMPTIED_DRAFT_SETTLE_MS);
  expect(removed).not.toHaveBeenCalled();

  unmount();
  vi.advanceTimersByTime(EMPTIED_DRAFT_SETTLE_MS);
  expect(removed.mock.calls).toEqual([["request-1", "draft"]]);
  stop();
  vi.useRealTimers();
});

it("cancelling a queued message takes its dashboard request from the queue", () => {
  vi.useFakeTimers();
  const removed = vi.fn(() => Promise.resolve("settled" as const));
  const stop = watchRemovedRequests("epic-1", removed);
  const item = queuedPromptItem(
    "next_turn",
    contentWithRequests(["request-1"]),
  );
  const { result } = renderHook(() => useChatQueueActions(baseInput({})));

  result.current.cancelQueuedItem(item);

  vi.advanceTimersByTime(REMOVED_REQUEST_SETTLE_MS);
  expect(removed.mock.calls).toEqual([["request-1", "queue"]]);
  stop();
  vi.useRealTimers();
});

/**
 * The composer draft saved underneath a queue edit
 * has no image root of its own. `editQueuedItem` replaces the persisted row
 * with the queued prompt's content, so `draft-mirror-coordinator.ts`'s root
 * source (which reads the CURRENT row only) stops seeing the saved
 * document's hash the instant that happens - a reconcile in that window
 * reaps the bytes, and cancel hands back a hash-only draft nothing can
 * resolve. The fix holds the saved snapshot as its own GC root from capture
 * until it is restored (custody transfers to the row) or discarded, and
 * releases on unmount.
 */
describe("the saved draft snapshot underneath a queue edit is a GC root", () => {
  const SAVED_HASH = "c".repeat(64);

  function savedDraftContent(): JsonContent {
    return {
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "img-saved",
            fileName: "screenshot.png",
            mimeType: "image/png",
            size: 128,
            hash: SAVED_HASH,
          },
        },
      ],
    };
  }

  /** Wires `replaceDraftContent` to the REAL composer draft store, the way
   * the chat tile does, so custody-transfer-on-restore is actually exercised
   * rather than swallowed by a no-op stub. */
  function realReplaceDraftContent(
    address: ChatDraftAddress,
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
  ): void {
    useComposerDraftStore.getState().replaceDraft(address, content, selection);
  }

  it("stays a live root WHILE the queue edit is open, even though the row now holds different content", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), null);

    const item = queuedPromptItem(
      "next_turn",
      // The queued prompt's own content carries NO image hash, so if the
      // saved snapshot were rooted only via the current row (the
      // mirror-coordinator source), this hash would already be unrooted the
      // moment `editQueuedItem` overwrites the row.
      { type: "doc", content: [{ type: "paragraph" }] },
    );
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({ replaceDraftContent: realReplaceDraftContent }),
      ),
    );

    result.current.editQueuedItem(item);

    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
  });

  it("stays rooted after cancelQueueEditMode restores the row (custody transfers, never a gap)", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), null);
    const item = queuedPromptItem("next_turn", {
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({ replaceDraftContent: realReplaceDraftContent }),
      ),
    );

    result.current.editQueuedItem(item);
    result.current.cancelQueueEditMode();

    // Now rooted via the RESTORED row itself (the mirror-coordinator source),
    // not the hold - but never unrooted in between.
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(NODE_ID))]
        ?.content,
    ).toEqual(savedDraftContent());
  });

  it("releases the hold on unmount, so a tile closed mid-queue-edit does not pin the bytes forever", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), null);
    const item = queuedPromptItem("next_turn", {
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    const { result, unmount } = renderHook(() =>
      useChatQueueActions(
        baseInput({ replaceDraftContent: realReplaceDraftContent }),
      ),
    );

    result.current.editQueuedItem(item);
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);

    // Closed with the edit still open and never restored - nothing else
    // names the saved hash once the hold is gone (the row now holds the
    // queued content, which carries no hash of its own).
    unmount();

    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(false);
  });
});

/**
 * R1: queue-edit Save and non-Save exits must release or transfer the saved
 * draft's image root. The discard effect (triggered when `editingQueueItemId`
 * goes back to `null`) used to clear `queuedEditRestoreDraftRef` directly,
 * without releasing `queue-edit-saved-draft:<nodeId>` - so the ref-clear and
 * the release could disagree, and a clean save (never restored, never
 * unmounted) left the discarded draft's hashes rooted for the tile's life.
 * The fix, `dropQueuedEditSnapshot`, is the ONLY place the ref is dropped and
 * always releases with it.
 */
describe("queue-edit Save and Move preserve saved-draft image custody", () => {
  const SAVED_HASH = "d".repeat(64);

  function savedDraftContent(): JsonContent {
    return {
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "img-saved",
            fileName: "screenshot.png",
            mimeType: "image/png",
            size: 128,
            hash: SAVED_HASH,
          },
        },
      ],
    };
  }

  function realReplaceDraftContent(
    address: ChatDraftAddress,
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
  ): void {
    useComposerDraftStore.getState().replaceDraft(address, content, selection);
  }

  function mountQueueActionsWithProps(
    initialProps: Pick<
      ChatQueueActionsInput,
      "editingQueueItemId" | "activeEditingQueueItemId"
    >,
  ) {
    const handle = createHandle();
    return renderHook(
      (
        props: Pick<
          ChatQueueActionsInput,
          "editingQueueItemId" | "activeEditingQueueItemId"
        >,
      ) =>
        useChatQueueActions(
          baseInput({
            handle,
            replaceDraftContent: realReplaceDraftContent,
            ...props,
          }),
        ),
      { initialProps },
    );
  }

  it("an accepted Save restores the held draft before releasing its image root", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), null);
    // Already mid-edit at mount, so the mount-time effect does not discard
    // anything yet.
    const { result, rerender } = mountQueueActionsWithProps({
      editingQueueItemId: "queue-1",
      activeEditingQueueItemId: "queue-1",
    });

    result.current.editQueuedItem(
      queuedPromptItem("next_turn", {
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
    );
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);

    // This is the accepted-Save callback, distinct from the effect that
    // discards a snapshot when editing ends for another reason.
    act(() => result.current.finishQueueEdit());
    rerender({ editingQueueItemId: null, activeEditingQueueItemId: null });

    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(NODE_ID))]
        ?.content,
    ).toEqual(savedDraftContent());
    useComposerDraftStore.getState().clearDraft(epic1Chat(NODE_ID));
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(false);
  });

  it("blocks moving a different row during an active edit without cancelling or releasing its draft", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), null);
    const cancel = vi.fn(() => "cancel-request");
    const { result } = renderHook(() =>
      useChatQueueActions(
        baseInput({
          editingQueueItemId: "queue-1",
          activeEditingQueueItemId: "queue-1",
          replaceDraftContent: realReplaceDraftContent,
          chatActions: fakeChatActions({ queueCancel: cancel }),
        }),
      ),
    );

    result.current.editQueuedItem(
      queuedPromptItem("next_turn", {
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
    );
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    result.current.editQueuedItem({
      ...queuedPromptItem("same_turn", {
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
      queueItemId: "queue-2",
      messageId: "message-2",
    });

    expect(cancel).not.toHaveBeenCalled();
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(NODE_ID))]
        ?.content,
    ).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
  });
});
