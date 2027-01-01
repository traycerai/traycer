/**
 * `use-chat-queue-actions.ts`'s custody-seeding half: `editQueuedItem` puts a
 * re-opened queued prompt's image hashes into the host-held set (against the
 * REAL `host-held-image-hashes` module - not mocked) so
 * submit's byte resolver never re-inlines megabytes the host already holds.
 * `restoreQueuedEditDraft` (reachable via `cancelQueueEditMode`) is the other
 * half: it must clear that claim when the queue-edit is abandoned.
 */
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createElement } from "react";
import { useStore } from "zustand";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";

import {
  useChatQueueActions,
  type ChatQueueActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-queue-actions";
import {
  useChatActions,
  type ChatActions,
} from "@/hooks/chats/use-chat-actions";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  __resetHostHeldImageHashesForTests,
  hostHeldImageHashes,
  setHostHeldImageHashes,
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type ChatSessionTestIdentity,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";

import { toast } from "sonner";
import { useChatSettingsWrites } from "@/hooks/chats/use-chat-settings-writes";
import {
  atlas,
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";

const writes = vi.hoisted(() => ({ profile: vi.fn(), settings: vi.fn() }));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicUpdateChatProfile: () => ({ mutateAsync: writes.profile }),
  useEpicUpdateChatRunSettings: () => ({ mutateAsync: writes.settings }),
}));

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

beforeEach(() => {
  __resetHostHeldImageHashesForTests();
  __resetComposerContentImageRootsForTests();
});

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({ drafts: {} });
  __resetComposerContentImageRootsForTests();
});

describe("editQueuedItem seeds host-held custody", () => {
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

describe("confirmed Move returns a queued row to the live composer", () => {
  const IDENTITY: ChatSessionTestIdentity = {
    epicId: "epic-1",
    chatId: NODE_ID,
    hostId: "host-a",
    snapshotHostId: "host-a",
    userId: "user-1",
  };

  function moveRow(
    queueItemId: string,
    messageId: string,
    content: JsonContent,
  ): ChatQueuedPromptItem {
    return {
      ...queuedPromptItem("same_turn", content),
      queueItemId,
      messageId,
    };
  }

  function lines(...values: string[]): JsonContent {
    return {
      type: "doc",
      content: values.map((text) =>
        text.length === 0
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text }] },
      ),
    };
  }

  function lastCancelId(frames: readonly ChatSubscribeClientFrame[]): string {
    const cancel = [...frames]
      .reverse()
      .find((frame) => frame.kind === "queueCancel");
    if (cancel?.kind !== "queueCancel")
      throw new Error("expected a queue cancel frame");
    return cancel.clientActionId;
  }

  function acknowledge(
    harness: LegacyChatSessionHarness,
    clientActionId: string,
    status: "accepted" | "rejected",
  ): void {
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: IDENTITY.epicId,
      chatId: IDENTITY.chatId,
      clientActionId,
      action: "queueCancel",
      status,
      reason:
        status === "accepted"
          ? null
          : "The queued prompt is no longer pending.",
      code: status === "accepted" ? null : "QUEUE_ITEM_NOT_FOUND",
      backgroundStopTaskIds: [],
      token: null,
    });
  }

  function reconnectWithRows(
    harness: LegacyChatSessionHarness,
    rows: readonly ChatQueuedPromptItem[],
  ): void {
    harness.callbacks().onConnectionStatus("closed", null, null, null);
    emitLegacySnapshot(harness.callbacks(), IDENTITY, {
      queue: { status: "idle", items: [...rows] },
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
  }

  async function mountedMove(
    initialDraft: JsonContent | null,
    rows: readonly ChatQueuedPromptItem[],
  ) {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const harness = createLegacyChatSessionHarness(IDENTITY);
    tileCounter += 1;
    const tileInstanceId = `${NODE_ID}-move-test-${String(tileCounter)}`;
    emitLegacySnapshot(harness.callbacks(), IDENTITY, {
      queue: { status: "idle", items: [...rows] },
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    if (initialDraft !== null)
      useComposerDraftStore
        .getState()
        .replaceDraft(epic1Chat(NODE_ID), initialDraft, null);
    const initialProps: Pick<
      ChatQueueActionsInput,
      "editingQueueItemId" | "activeEditingQueueItemId"
    > = {
      editingQueueItemId: null,
      activeEditingQueueItemId: null,
    };
    const hook = renderHook(
      ({ editingQueueItemId, activeEditingQueueItemId }: typeof initialProps) =>
        useChatQueueActions(
          baseInput({
            handle: harness.handle,
            tileInstanceId,
            editingQueueItemId,
            activeEditingQueueItemId,
            chatActions: fakeChatActions({
              queueCancel: harness.handle.store.getState().queueCancel,
            }),
            replaceDraftContent: (address, content, selection) => {
              useComposerDraftStore
                .getState()
                .replaceDraft(address, content, selection);
              handleRef.current?.syncContent(content, selection);
            },
          }),
        ),
      {
        initialProps,
      },
    );
    const mounted = render(
      createElement(ComposerPromptEditor, {
        ref: (value: ComposerPromptEditorHandle | null) => {
          handleRef.current = value;
        },
        initialContent: initialDraft ?? lines(""),
        initialSelection: null,
        pickerStore: createComposerPickerStore(),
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
            .setSnapshot(epic1Chat(NODE_ID), content, selection);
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
    const stopDraftSync = useComposerDraftStore.subscribe((state, previous) => {
      const key = chatDraftKey(epic1Chat(NODE_ID));
      const live = state.drafts[key];
      const old = previous.drafts[key];
      if (
        live !== undefined &&
        live.resetEpoch !== old?.resetEpoch &&
        handleRef.current?.isReady()
      ) {
        handleRef.current.syncContent(live.content, live.selection);
      }
    });
    await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));
    if (handleRef.current === null)
      throw new Error("expected mounted composer");
    return {
      actions: hook.result.current,
      editor: editorOf(
        within(mounted.container).getByTestId("composer-editor"),
      ),
      handle: handleRef.current,
      harness,
      stopDraftSync,
      unmount: mounted.unmount,
      unmountHook: hook.unmount,
      rerender: hook.rerender,
    };
  }

  const subscriptions: Array<() => void> = [];
  const harnesses: LegacyChatSessionHarness[] = [];
  let tileCounter = 0;
  afterEach(() => {
    subscriptions.splice(0).forEach((stop) => stop());
    harnesses.splice(0).forEach((harness) => {
      harness.handle.store.getState().dispose();
    });
  });

  it("keeps the draft on refusal, retries, and delivers exactly one copy on acceptance", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
    const first = lastCancelId(mounted.harness.sent);
    act(() => acknowledge(mounted.harness, first, "rejected"));
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));

    act(() => mounted.actions.editQueuedItem(row));
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    expect(mounted.handle.getJSON()).toEqual(lines("A", "", "draft"));
  });

  it("composes accepted Move above edits made while the reply is pending", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    act(() => {
      mounted.editor.commands.setTextSelection(
        mounted.editor.state.doc.content.size - 1,
      );
      mounted.editor.commands.insertContent(" typed");
    });
    vi.stubGlobal(
      "ClipboardEvent",
      class PasteEvent extends Event {
        readonly clipboardData = null;
      },
    );
    try {
      act(() => {
        mounted.editor.view.pasteHTML("<p>pasted line</p><p></p>");
      });
    } finally {
      vi.unstubAllGlobals();
    }
    act(() => {
      mounted.editor.commands.undo();
    });
    act(() => {
      mounted.editor.commands.insertContent({
        type: "imageAttachment",
        attrs: {
          id: "crop-1",
          fileName: "crop.png",
          mimeType: "image/png",
          size: 4,
          b64content: "AAAA",
        },
      });
    });
    act(() => {
      mounted.editor.commands.insertContent(" final");
    });
    const latest = mounted.handle.getJSON();
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    expect(mounted.handle.getJSON()).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "A" }] },
        { type: "paragraph" },
        ...(latest.content ?? []),
      ],
    });
  });

  it("leaves a Move pending when a reconnect snapshot still has the row, then accepts a fresh press", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    const firstId = lastCancelId(mounted.harness.sent);
    reconnectWithRows(mounted.harness, [row]);
    expect(mounted.harness.handle.store.getState().connectionStatus).toBe(
      "open",
    );
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
    act(() => mounted.actions.editQueuedItem(row));
    const secondId = lastCancelId(mounted.harness.sent);
    expect(secondId).not.toBe(firstId);
    act(() => acknowledge(mounted.harness, secondId, "accepted"));
    expect(mounted.handle.getJSON()).toEqual(lines("A", "", "draft"));
  });

  it("delivers once when the lost reply is settled by a reconnect snapshot without the row", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
    reconnectWithRows(mounted.harness, []);
    const delivered = mounted.handle.getJSON();
    expect(delivered).toEqual(lines("A", "", "draft"));
    expect(
      mounted.harness.sent.filter((frame) => frame.kind === "queueCancel"),
    ).toHaveLength(1);
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    expect(mounted.handle.getJSON()).toEqual(delivered);
  });

  it("keeps two identical rows distinct when their confirmations arrive in reverse order", async () => {
    const first = moveRow("queue-A", "message-A", lines("same"));
    const second = moveRow("queue-B", "message-B", lines("same"));
    const mounted = await mountedMove(lines("draft"), [first, second]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => {
      mounted.actions.editQueuedItem(first);
      mounted.actions.editQueuedItem(second);
    });
    const ids = mounted.harness.sent
      .filter((frame) => frame.kind === "queueCancel")
      .map((frame) => frame.clientActionId);
    expect(ids).toHaveLength(2);
    const [idA, idB] = ids;
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
    act(() => acknowledge(mounted.harness, idB, "accepted"));
    expect(mounted.handle.getJSON()).toEqual(lines("same", "", "draft"));
    act(() => acknowledge(mounted.harness, idA, "accepted"));
    expect(mounted.handle.getJSON()).toEqual(
      lines("same", "", "same", "", "draft"),
    );
  });

  it("does not change an empty composer before an accepted Move", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(null, [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    expect(mounted.handle.getJSON()).toEqual(lines(""));
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    expect(mounted.handle.getJSON()).toEqual(lines("A"));
  });

  it("joins a confirmed Move into the saved draft when another row opens after its request", async () => {
    const rowA = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [rowA]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(rowA));
    const moveId = lastCancelId(mounted.harness.sent);
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));

    const rowB: ChatQueuedPromptItem = {
      ...moveRow("queue-B", "message-B", lines("B")),
      delivery: "next_turn",
    };
    act(() => mounted.actions.editQueuedItem(rowB));
    expect(mounted.handle.getJSON()).toEqual(lines("B"));
    act(() => acknowledge(mounted.harness, moveId, "accepted"));
    expect(mounted.handle.getJSON()).toEqual(lines("B"));

    act(() => mounted.actions.cancelQueueEditMode());
    expect(mounted.handle.getJSON()).toEqual(lines("A", "", "draft"));
  });

  it("keeps the inherited image root beside a moved file when the Move is accepted", async () => {
    const inheritedHash = "e".repeat(64);
    const movedHash = "f".repeat(64);
    const savedImage = docWithImageHash(inheritedHash);
    const movedFile: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "file and crop" },
            {
              type: "fileAttachment",
              attrs: {
                id: "file-move",
                hash: "a".repeat(64),
                fileName: "notes.txt",
                mediaType: "text/plain",
                size: 1,
                uploadState: null,
              },
            },
          ],
        },
        {
          type: "imageAttachment",
          attrs: {
            id: "crop-root",
            fileName: "crop.png",
            mimeType: "image/png",
            size: 4,
            hash: movedHash,
          },
        },
      ],
    };
    const row = moveRow("queue-A", "message-A", movedFile);
    const mounted = await mountedMove(savedImage, [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    const normalizedSavedImage = mounted.handle.getJSON();
    setHostHeldImageHashes(NODE_ID, null, [inheritedHash]);
    act(() => mounted.actions.editQueuedItem(row));
    expect(mounted.handle.getJSON()).toEqual(normalizedSavedImage);
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    let matchingFileCount = 0;
    let matchingCropCount = 0;
    mounted.editor.state.doc.descendants((node) => {
      if (
        node.type.name === "fileAttachment" &&
        node.attrs.fileName === "notes.txt"
      )
        matchingFileCount += 1;
      if (node.type.name === "imageAttachment" && node.attrs.hash === movedHash)
        matchingCropCount += 1;
    });
    expect(matchingFileCount).toBe(1);
    expect(matchingCropCount).toBe(1);
    expect(hostHeldImageHashes(NODE_ID, null).has(inheritedHash)).toBe(true);
    expect(hostHeldImageHashes(NODE_ID, null).has(movedHash)).toBe(true);
    expect(landingLiveImageRootHashes().has(inheritedHash)).toBe(true);
    expect(landingLiveImageRootHashes().has(movedHash)).toBe(true);
  });

  it("keeps a confirmed Move when its origin tile closes and a sibling stays open", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const sibling = await mountedMove(lines("draft"), [row]);
    const origin = await mountedMove(lines("draft"), [row]);
    subscriptions.push(sibling.stopDraftSync, origin.stopDraftSync);
    harnesses.push(sibling.harness, origin.harness);
    act(() => origin.actions.editQueuedItem(row));
    const actionId = lastCancelId(origin.harness.sent);

    const previousCanvases = useEpicCanvasStore.getState().canvasByTabId;
    useEpicCanvasStore.setState({ canvasByTabId: {} });
    try {
      origin.unmount();
      origin.unmountHook();
      origin.stopDraftSync();
      act(() => acknowledge(origin.harness, actionId, "accepted"));
    } finally {
      useEpicCanvasStore.setState({ canvasByTabId: previousCanvases });
    }

    expect(sibling.handle.getJSON()).toEqual(lines("A", "", "draft"));
  });

  it("delivers a confirmed Move from a disposed session when the chat reopens", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    lastCancelId(mounted.harness.sent);
    const previousCanvases = useEpicCanvasStore.getState().canvasByTabId;
    useEpicCanvasStore.setState({ canvasByTabId: {} });
    try {
      mounted.unmount();
      mounted.unmountHook();
      mounted.stopDraftSync();
      mounted.harness.handle.store.getState().dispose();

      const reopened = createLegacyChatSessionHarness(IDENTITY);
      harnesses.push(reopened);
      emitLegacySnapshot(reopened.callbacks(), IDENTITY, {
        queue: { status: "idle", items: [] },
        pendingFallback: undefined,
        pendingReturn: undefined,
      });

      expect(reopened.handle.store.getState().connectionStatus).toBe("open");
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat(NODE_ID))
        ]?.content,
      ).toEqual(lines("A", "", "draft"));
    } finally {
      useEpicCanvasStore.setState({ canvasByTabId: previousCanvases });
    }
  });

  it("sends only one request for two rapid presses on the same row", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => {
      mounted.actions.editQueuedItem(row);
      mounted.actions.editQueuedItem(row);
    });
    expect(
      mounted.harness.sent.filter((frame) => frame.kind === "queueCancel"),
    ).toHaveLength(1);
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    expect(mounted.handle.getJSON()).toEqual(lines("A", "", "draft"));
  });

  it("composes over a replacement draft written while the Move waits", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    act(() => mounted.actions.editQueuedItem(row));
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), lines("replacement"), null);
    expect(mounted.handle.getJSON()).toEqual(lines("replacement"));
    act(() =>
      acknowledge(
        mounted.harness,
        lastCancelId(mounted.harness.sent),
        "accepted",
      ),
    );
    expect(mounted.handle.getJSON()).toEqual(lines("A", "", "replacement"));
  });

  it("leaves the composer unchanged when the session is offline", async () => {
    const row = moveRow("queue-A", "message-A", lines("A"));
    const mounted = await mountedMove(lines("draft"), [row]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    mounted.harness.callbacks().onConnectionStatus("closed", null, null, null);
    act(() => mounted.actions.editQueuedItem(row));
    expect(
      mounted.harness.sent.filter((frame) => frame.kind === "queueCancel"),
    ).toEqual([]);
    expect(mounted.handle.getJSON()).toEqual(lines("draft"));
  });

  it.each(["save", "cancel"] as const)(
    "keeps pending Move A when a different tile opens B and then %s",
    async (decision) => {
      const rowA = moveRow("queue-A", "message-A", lines("A"));
      const rowB: ChatQueuedPromptItem = {
        ...moveRow("queue-B", "message-B", lines("B")),
        delivery: "next_turn",
      };
      const origin = await mountedMove(lines("draft"), [rowA, rowB]);
      const pencil = await mountedMove(lines("draft"), [rowA, rowB]);
      subscriptions.push(origin.stopDraftSync, pencil.stopDraftSync);
      harnesses.push(origin.harness, pencil.harness);
      act(() => origin.actions.editQueuedItem(rowA));
      const moveId = lastCancelId(origin.harness.sent);
      expect(origin.handle.getJSON()).toEqual(lines("draft"));
      act(() => pencil.actions.editQueuedItem(rowB));
      expect(pencil.handle.getJSON()).toEqual(lines("B"));
      act(() => acknowledge(origin.harness, moveId, "accepted"));
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat(NODE_ID))
        ]?.content,
      ).toEqual(lines("B"));

      act(() => {
        if (decision === "save") pencil.actions.finishQueueEdit();
        else pencil.actions.cancelQueueEditMode();
      });
      expect(
        useComposerDraftStore.getState().drafts[
          chatDraftKey(epic1Chat(NODE_ID))
        ]?.content,
      ).toEqual(lines("A", "", "draft"));
    },
  );

  it("keeps confirmed words through a pencil unmount", async () => {
    const rowA = moveRow("queue-A", "message-A", lines("A"));
    const rowB: ChatQueuedPromptItem = {
      ...moveRow("queue-B", "message-B", lines("B")),
      delivery: "next_turn",
    };
    const origin = await mountedMove(lines("draft"), [rowA, rowB]);
    const pencil = await mountedMove(lines("draft"), [rowA, rowB]);
    subscriptions.push(origin.stopDraftSync, pencil.stopDraftSync);
    harnesses.push(origin.harness, pencil.harness);
    act(() => origin.actions.editQueuedItem(rowA));
    act(() => pencil.actions.editQueuedItem(rowB));
    act(() =>
      acknowledge(
        origin.harness,
        lastCancelId(origin.harness.sent),
        "accepted",
      ),
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(NODE_ID))]
        ?.content,
    ).toEqual(lines("B"));

    pencil.unmount();
    pencil.unmountHook();
    pencil.stopDraftSync();
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(NODE_ID))]
        ?.content,
    ).toEqual(lines("A", "", "B"));
  });

  it("keeps all three host hashes when changed B leaves after hash-only A was confirmed", async () => {
    const hashA = "1".repeat(64);
    const hashB = "2".repeat(64);
    const savedDraftHash = "3".repeat(64);
    const rowA = moveRow("queue-A", "message-A", docWithImageHash(hashA));
    const rowB: ChatQueuedPromptItem = {
      ...moveRow("queue-B", "message-B", docWithImageHash(hashB)),
      delivery: "next_turn",
    };
    const mounted = await mountedMove(docWithImageHash(savedDraftHash), [
      rowA,
      rowB,
    ]);
    subscriptions.push(mounted.stopDraftSync);
    harnesses.push(mounted.harness);
    setHostHeldImageHashes(NODE_ID, null, [savedDraftHash]);

    act(() => mounted.actions.editQueuedItem(rowA));
    const moveId = lastCancelId(mounted.harness.sent);
    act(() => mounted.actions.editQueuedItem(rowB));
    const normalizedB = mounted.handle.getJSON();
    mounted.rerender({
      editingQueueItemId: "queue-B",
      activeEditingQueueItemId: "queue-B",
    });
    expect(mounted.handle.getJSON()).toEqual(normalizedB);
    act(() => acknowledge(mounted.harness, moveId, "accepted"));
    expect(mounted.handle.getJSON()).toEqual(normalizedB);
    act(() => {
      mounted.editor.commands.insertContent(" changed");
    });
    mounted.rerender({
      editingQueueItemId: "queue-B",
      activeEditingQueueItemId: null,
    });

    expect(hostHeldImageHashes(NODE_ID, null).has(hashA)).toBe(true);
    expect(hostHeldImageHashes(NODE_ID, null).has(hashB)).toBe(true);
    expect(hostHeldImageHashes(NODE_ID, null).has(savedDraftHash)).toBe(true);
    let imageA = 0;
    let imageB = 0;
    let savedDraftImage = 0;
    mounted.editor.state.doc.descendants((node) => {
      if (node.type.name !== "imageAttachment") return;
      if (node.attrs.hash === hashA) imageA += 1;
      if (node.attrs.hash === hashB) imageB += 1;
      if (node.attrs.hash === savedDraftHash) savedDraftImage += 1;
    });
    expect(imageA).toBe(1);
    expect(imageB).toBe(1);
    expect(savedDraftImage).toBe(1);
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

describe("changing the paying account of a running Traycer chat", () => {
  const identity = {
    hostId: "host-a",
    snapshotHostId: "host-a",
    userId: "user-1",
    epicId: "epic-1",
    chatId: NODE_ID,
  };
  const held: ChatRunSettings = {
    ...SETTINGS,
    harnessId: "traycer",
    profileId: "traycer:team:team-a",
  };
  const picked = { ...held, profileId: "traycer:team:team-b" };
  function mountChange(initial: ChatRunSettings, editing: string | null) {
    installPayers(identity.hostId, atlas);
    const answer = Promise.withResolvers<{ updated: boolean }>();
    const requested = Promise.withResolvers<void>();
    writes.profile
      .mockReset()
      .mockResolvedValue({ updated: true })
      .mockImplementationOnce(() => {
        requested.resolve();
        return answer.promise;
      });
    writes.settings.mockReset().mockResolvedValue({ updated: true });
    const session = createLegacyChatSessionHarness(identity);
    const { handle, sent } = session;
    onTestFinished(() => {
      handle.dispose();
      toast.dismiss();
    });
    const own = {
      ...queuedPromptItem("next_turn", docWithImageHash(IMAGE_HASH)),
      settings: initial,
      accountContext: atlas,
    };
    emitLegacySnapshot(session.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
      queue: {
        status: "running",
        items: [
          own,
          {
            ...own,
            queueItemId: "agent",
            messageId: "agent",
            delivery: "same_turn",
            sender: {
              type: "agent",
              harnessId: "claude",
              agentId: "agent-1",
              displayName: null,
              reply: { expectsReply: false },
              inReplyTo: null,
            },
          },
          {
            ...own,
            queueItemId: "paused",
            messageId: "paused",
            status: "paused",
          },
          {
            ...own,
            queueItemId: "other",
            messageId: "other",
            sender: { type: "user", userId: "someone-else" },
          },
        ],
      },
    });
    const chat = handle.store.getState().chat;
    if (!chat) throw new Error("missing chat");
    handle.store.setState({
      chat: { ...chat, settings: initial },
      currentComposerSettings: initial,
      runStatus: "running",
    });
    const { result } = renderHook(() => {
      const settingsWrites = useChatSettingsWrites({
        ...identity,
        handle,
        keptPicksChat: identity,
      });
      const actions = useChatQueueActions(
        baseInput({
          handle,
          chatActions: useChatActions(handle),
          settingsWrites,
          currentComposerSettings:
            useStore(handle.store, (state) => state.currentComposerSettings) ??
            initial,
          activeEditingQueueItemId: editing,
          nextStepSettings: picked,
          sendWaitsRefusal: settingsWrites.accountChangeRefusal,
        }),
      );
      return actions;
    });
    return {
      pick: (settings: ChatRunSettings) =>
        act(() =>
          result.current.handleComposerSettingsChange(settings, settings),
        ),
      session,
      answer,
      requested: requested.promise,
      handle,
      sent,
      sendNow: () => result.current.steerQueuedItemNow(own),
    };
  }

  it("moves both people's pending messages in one edit after both writes, including the open row", async () => {
    const { answer, requested, sent, sendNow, pick, session, handle } =
      mountChange(held, "queue-1");
    const saved = Promise.withResolvers<{ updated: boolean }>();
    writes.settings.mockReturnValueOnce(saved.promise);
    pick(picked);
    await requested;
    expect(writes.profile).toHaveBeenCalledExactlyOnceWith({
      epicId: "epic-1",
      chatId: NODE_ID,
      profileId: picked.profileId,
    });
    act(sendNow);
    expect(toast.getToasts()).toContainEqual(
      expect.objectContaining({
        title: "The account is changing. Try again in a moment.",
      }),
    );
    expect(sent).toEqual([]);
    expect(writes.settings).not.toHaveBeenCalled();
    await act(async () => {
      answer.resolve({ updated: true });
      await answer.promise;
    });
    expect(writes.settings).toHaveBeenCalledExactlyOnceWith({
      epicId: "epic-1",
      chatId: NODE_ID,
      settings: picked,
    });

    expect(sent).toEqual([]);
    await act(async () => {
      saved.resolve({ updated: true });
      await saved.promise;
    });
    expect(sent).toMatchObject([
      {
        kind: "queueSettingsRestamp",
        settings: picked,
        accountContext: birch,
        excludeQueueItemId: null,
      },
    ]);

    // Queue rows are host-owned. The bulk edit has no item ids, and the
    // stream reports the changed rows separately.
    const rows = handle.store.getState().queue.items;
    const [bulk] = sent;
    if (bulk.kind !== "queueSettingsRestamp")
      throw new Error("expected bulk edit");
    act(() =>
      session.callbacks().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: identity.epicId,
        chatId: NODE_ID,
        queue: {
          status: "running",
          items: rows.map((row) =>
            row.kind === "prompt" &&
            row.sender.type === "user" &&
            row.status === "pending" &&
            row.queueItemId !== bulk.excludeQueueItemId
              ? {
                  ...row,
                  settings: bulk.settings,
                  accountContext: bulk.accountContext,
                }
              : row,
          ),
        },
      }),
    );
    expect(handle.store.getState().queue.items).toMatchObject([
      { queueItemId: "queue-1", settings: picked, accountContext: birch },
      { queueItemId: "agent", settings: held, accountContext: atlas },
      { queueItemId: "paused", settings: held, accountContext: atlas },
      { queueItemId: "other", settings: picked, accountContext: birch },
    ]);

    // The two rows still on Atlas must not trigger another bulk edit.
    act(() => handle.store.getState().restampQueuedItemSettings(picked, null));
    expect(sent).toHaveLength(1);
  });

  it("waits for the last pick before moving the queue from Atlas through Birch to Personal", async () => {
    const { pick, answer, requested, sent } = mountChange(held, null);
    const last = { ...held, profileId: "traycer:personal" };
    const personal = Promise.withResolvers<{ updated: boolean }>();
    writes.profile.mockReturnValueOnce(personal.promise);
    pick(picked);
    await requested;
    pick(last);
    await act(async () => {
      answer.resolve({ updated: true });
      await answer.promise;
    });
    expect(writes.profile).toHaveBeenLastCalledWith(
      expect.objectContaining({ profileId: last.profileId }),
    );
    const before = [...sent];
    await act(async () => {
      personal.resolve({ updated: true });
      await personal.promise;
    });
    expect(before).toEqual([]);
    expect(sent).toMatchObject([
      {
        kind: "queueSettingsRestamp",
        settings: last,
        accountContext: { type: "PERSONAL" },
      },
    ]);
  });

  it("waits for the first Traycer settings write when leaving Codex", async () => {
    const { pick, sent } = mountChange(SETTINGS, null);
    const saved = Promise.withResolvers<{ updated: boolean }>();
    const saving = Promise.withResolvers<void>();
    writes.settings.mockImplementationOnce(() => {
      saving.resolve();
      return saved.promise;
    });
    pick(picked);
    await saving.promise;
    expect(writes.profile).not.toHaveBeenCalled();
    expect(writes.settings).toHaveBeenCalledWith(
      expect.objectContaining({ settings: picked }),
    );
    expect(sent).toEqual([]);
    await act(async () => {
      saved.resolve({ updated: true });
      await saved.promise;
    });
    expect(sent).toMatchObject([
      { kind: "queueSettingsRestamp", settings: picked, accountContext: birch },
    ]);
  });

  it("mirrors a model change immediately except for the open row", async () => {
    const { pick, sent } = mountChange(held, "queue-1");
    const model = { ...held, model: "another-model" };
    const saved = Promise.withResolvers<{ updated: boolean }>();
    writes.settings.mockReturnValueOnce(saved.promise);
    pick(model);
    const immediate = [...sent];
    await act(async () => {
      saved.resolve({ updated: true });
      await saved.promise;
    });
    expect(immediate).toMatchObject([
      {
        kind: "queueSettingsRestamp",
        settings: model,
        accountContext: atlas,
        excludeQueueItemId: "queue-1",
      },
    ]);
    expect(writes.profile).not.toHaveBeenCalled();
  });

  it.each([
    "profile refused",
    "profile failed",
    "settings refused",
    "settings failed",
  ])(
    "shows the payer the computer kept and refreshes without moving the queue when %s",
    async (failure) => {
      const { pick, answer, requested, sent, handle } = mountChange(held, null);
      const refresh = vi.spyOn(handle.store.getState(), "wake");
      const moved = failure.startsWith("settings");
      if (failure === "settings refused")
        writes.settings.mockResolvedValueOnce({ updated: false });
      if (failure === "settings failed")
        writes.settings.mockRejectedValueOnce(new Error("offline"));
      pick(picked);
      await requested;
      expect(handle.store.getState().currentComposerSettings).toEqual(picked);
      await act(async () => {
        if (failure === "profile failed") answer.reject(new Error("refused"));
        else answer.resolve({ updated: moved });
        await answer.promise.catch(() => undefined);
      });
      expect(writes.settings).toHaveBeenCalledTimes(moved ? 1 : 0);
      expect(handle.store.getState().currentComposerSettings).toEqual(
        moved ? picked : held,
      );
      expect(toast.getToasts()).toMatchObject([
        { title: "Couldn't change the account." },
      ]);
      expect(sent).toEqual([]);
      expect(refresh).toHaveBeenCalled();
      if (failure === "profile refused") {
        const shown = handle.store.getState().currentComposerSettings;
        if (!shown) throw new Error("expected restored settings");
        const model = { ...shown, model: "another-model" };
        const saving = Promise.withResolvers<void>();
        writes.settings.mockImplementationOnce(() => {
          saving.resolve();
          return Promise.resolve({ updated: true });
        });
        await act(async () => {
          pick(model);
          await saving.promise;
        });
        expect(writes.profile).toHaveBeenCalledOnce();
        expect(writes.settings).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            settings: { ...held, model: model.model },
          }),
        );
      }
    },
  );

  it.each(["refusal", "error"])(
    "keeps the account %s and its reason when a model is picked during the write",
    async (kind) => {
      const { pick, answer, requested } = mountChange(held, null);
      pick(picked);
      await requested;
      pick({ ...picked, model: "another-model" });
      await act(async () => {
        if (kind === "error")
          answer.reject(
            new HostRpcError({
              code: "PROFILE_NOT_FOUND",
              message: "Atlas has no seat for you.",
              requestId: "r",
              method: "epic.updateChatProfile",
              fatalDetails: null,
            }),
          );
        else answer.resolve({ updated: false });
        await answer.promise.catch(() => undefined);
      });
      expect(writes.profile.mock.calls).toEqual([
        [
          {
            epicId: identity.epicId,
            chatId: NODE_ID,
            profileId: picked.profileId,
          },
        ],
      ]);
      expect(writes.settings).not.toHaveBeenCalled();
      expect(toast.getToasts()).toMatchObject([
        {
          title:
            kind === "error"
              ? "Atlas has no seat for you."
              : "Couldn't change the account.",
        },
      ]);
    },
  );
});
