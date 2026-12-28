import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useAuthStore } from "@/stores/auth/auth-store";
/**
 * `use-chat-queue-actions.ts`'s custody-seeding half: `editQueuedItem` puts a
 * re-opened queued prompt's image hashes into the host-held set (against the
 * REAL `host-held-image-hashes` module - not mocked) so
 * submit's byte resolver never re-inlines megabytes the host already holds.
 * `restoreQueuedEditDraft` (reachable via `cancelQueueEditMode`) is the other
 * half: it must clear that claim when the queue-edit is abandoned.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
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
    handle: createHandle(),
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
  cleanup();
  window.localStorage.clear();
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

it("a draft a queue edit has set aside still holds its dashboard request, even after the edit's tile is gone", () => {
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
  expect(removed).not.toHaveBeenCalled();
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

  it("transfers the image hold to the restored draft on unmount", () => {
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

    unmount();
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    useComposerDraftStore.getState().clearDraft(epic1Chat(NODE_ID));
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(false);
  });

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

  it("hands the exact saved selection and image back to an empty box and releases its hold", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), {
        from: 1,
        to: 1,
      });
    const { result, rerender } = mountQueueActionsWithProps({
      editingQueueItemId: "queue-1",
      activeEditingQueueItemId: null,
    });

    result.current.editQueuedItem(
      queuedPromptItem("next_turn", {
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
    );
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);

    rerender({ editingQueueItemId: null, activeEditingQueueItemId: null });
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(NODE_ID))]
        ?.selection,
    ).toEqual({ from: 1, to: 1 });
    useComposerDraftStore.getState().clearDraft(epic1Chat(NODE_ID));
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(false);
  });

  it("switching a normal queue edit into the same_turn branch releases the root once editing mode clears", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(epic1Chat(NODE_ID), savedDraftContent(), null);
    const { result, rerender } = mountQueueActionsWithProps({
      editingQueueItemId: "queue-1",
      activeEditingQueueItemId: null,
    });

    result.current.editQueuedItem(
      queuedPromptItem("next_turn", {
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
    );
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);

    result.current.editQueuedItem(
      queuedPromptItem("same_turn", {
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
    );
    rerender({ editingQueueItemId: null, activeEditingQueueItemId: null });
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(true);
    useComposerDraftStore.getState().clearDraft(epic1Chat(NODE_ID));
    expect(landingLiveImageRootHashes().has(SAVED_HASH)).toBe(false);
  });
});

it("keeps a sibling's newer picture and the earlier picture on page hide", () => {
  const other = "b".repeat(64);
  const row = epic1Chat(NODE_ID);
  const replaceDraftContent = useComposerDraftStore.getState().replaceDraft;
  replaceDraftContent(row, docWithImageHash(IMAGE_HASH), null);
  const { result } = renderHook(() =>
    useChatQueueActions(baseInput({ replaceDraftContent })),
  );
  result.current.editQueuedItem(
    queuedPromptItem("next_turn", { type: "doc", content: [] }),
  );
  replaceDraftContent(row, docWithImageHash(other), null);
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  const restored = useComposerDraftStore.getState().drafts[chatDraftKey(row)];
  expect(
    restored?.content.content
      ?.filter((node) => node.type === "imageAttachment")
      .map((node) => node.attrs?.hash),
  ).toEqual([other, IMAGE_HASH]);
});

it("puts the draft back before sign-out and cannot restore it over another account", () => {
  const row = epic1Chat(NODE_ID);
  const replaceDraftContent = useComposerDraftStore.getState().replaceDraft;
  const auth = useAuthStore.getState();
  const signOut = useSignOutConfirmStore.getState();
  try {
    useAuthStore.setState({
      contextMetadata: { userId: "first", username: "first" },
    });
    replaceDraftContent(row, docWithImageHash(IMAGE_HASH), null);
    const { result, unmount } = renderHook(() =>
      useChatQueueActions(baseInput({ replaceDraftContent })),
    );
    result.current.editQueuedItem(
      queuedPromptItem("next_turn", { type: "doc", content: [] }),
    );
    act(() => useSignOutConfirmStore.setState({ status: "pending" }));
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(row)]?.content,
    ).toEqual(docWithImageHash(IMAGE_HASH));
    result.current.editQueuedItem(
      queuedPromptItem("next_turn", { type: "doc", content: [] }),
    );
    useAuthStore.setState({
      contextMetadata: { userId: "second", username: "second" },
    });
    unmount();
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(row)],
    ).toBeUndefined();
  } finally {
    useAuthStore.setState(auth);
    useSignOutConfirmStore.setState(signOut);
  }
});
