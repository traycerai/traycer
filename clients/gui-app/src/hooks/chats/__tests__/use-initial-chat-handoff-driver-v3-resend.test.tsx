import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";

import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createChatSessionStore,
  type AcceptedChatAction,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  isLandingDraftRetirementKey,
  pendingWholeLandingDraftDeleteOwner,
  resetLandingDraftRetirementsForTests,
  wholeDraftSourceWitness,
} from "@/lib/drafts/landing-draft-retirement";
import { wholeLandingDraft } from "@/lib/drafts/save-unsent-whole-draft";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import {
  initialChatHandoffKey,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { putImage } from "@/lib/composer/landing-image-store";
import {
  putDraftBlobs,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useQueueEditWorkspace,
  type QueueEditSession,
} from "@/components/epic-canvas/renderers/use-queue-edit-workspace";
import {
  queueEditOpenForChat,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { SEND_NOT_RECORDED_NOTICE_CODE } from "@/stores/chats/chat-queue-reconciler";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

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

const EPIC_ID = "epic-v3-resend";
const CHAT_ID = "chat-v3-resend";
const HOST_ID = "host-v3-resend";
const USER_ID = "user-1";

const SCOPE: InitialChatHandoffScope = {
  hostId: HOST_ID,
  userId: USER_ID,
  epicId: EPIC_ID,
};

/**
 * A host that acknowledges every `drafts.putBlob`. Both members are typed
 * against `DraftBlobClient` and neither is cast: the upload rides
 * `requestWithOptions` (it needs the idempotency key and the large-body
 * budget), and a fake carrying only `request` would type-check against nothing.
 */
const ACKING_BLOB_CLIENT: DraftBlobClient = {
  request: () => Promise.reject(new Error("unexpected request call")),
  requestWithOptions: ((method: string) =>
    method === "drafts.putBlob"
      ? Promise.resolve({ ok: true as const })
      : Promise.reject(
          new Error(`unexpected method ${method}`),
        )) as HostRequester<HostRpcRegistry>["requestWithOptions"],
};

function pngBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]);
}

function signedInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

/**
 * `bridgeSupported` is threaded rather than defaulted - the lint gate forbids
 * default parameter values, and an explicit `false` at the legacy call site is
 * the more honest reading anyway: that case is about a document with no hash at
 * all, so the flag must not be what carries it.
 */
function noopChatStreamClientFactory(bridgeSupported: boolean) {
  return () => ({
    sendAction: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    draftBlobBridgeSupported: () => bridgeSupported,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    close: () => undefined,
  });
}

function buildHandle(bridgeSupported: boolean): ChatSessionStoreHandle {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: noopChatStreamClientFactory(bridgeSupported),
  });
}

/**
 * `draftBlobBridgeSupported` is seeded on the STATE as well as answered by the
 * factory. The store recomputes the field from the live stream client when a
 * subscribe lands, and these cases never subscribe - so the factory alone would
 * leave the field at its `false` initial value and the "supported" pins would
 * pass for the wrong reason.
 */
function markSnapshotLoadedAndActable(
  handle: ChatSessionStoreHandle,
  bridgeSupported: boolean,
): void {
  const chat: Chat = {
    id: CHAT_ID,
    parentId: null,
    userId: USER_ID,
    hostId: HOST_ID,
    title: "Test Chat",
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
    lastDeliveredRolesDigest: null,
  };
  handle.store.setState({
    connectionStatus: "open",
    snapshotLoaded: true,
    access: { role: "owner", ownerUserId: USER_ID, canAct: true },
    chat,
    draftBlobBridgeSupported: bridgeSupported,
  });
}

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function b64ImageContent(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 12,
              byHashEligible: true,
              b64content: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            },
          },
          { type: "text", text: "hello" },
        ],
      },
    ],
  };
}

function byHashImageDoc(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 12,
              byHashEligible: true,
              hash,
            },
          },
          { type: "text", text: "hello" },
        ],
      },
    ],
  };
}

function findImageAttrs(
  content: JsonContent,
): Readonly<Record<string, unknown>> | null {
  if (content.type === "imageAttachment" && content.attrs !== undefined) {
    return content.attrs;
  }
  for (const child of content.content ?? []) {
    const found = findImageAttrs(child);
    if (found !== null) return found;
  }
  return null;
}

function registerWaitingChatHandoff(content: JsonContent): void {
  const store = useInitialChatHandoffStore.getState();
  store.register({
    ...SCOPE,
    chatId: CHAT_ID,
    content,
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    messageId: "msg-1",
    clientActionId: "cai-1",
    createdAt: 1,
  });
  store.markChatCreated(SCOPE, CHAT_ID);
  store.markWaitingChat(SCOPE);
}

function mountDriver(
  handle: ChatSessionStoreHandle,
  isQueueEditOpen: () => boolean,
) {
  // Constructed ONCE per mount, outside the render callback, and that placement
  // is load-bearing rather than tidiness. `useSeededSendContent` lists this
  // getter in an effect dependency array and that effect calls `setResolved` on
  // both arms, so an identity that changes per render is an unbounded
  // render -> effect -> setState -> render loop: it allocated past 4.5 GB and
  // killed the vitest worker, which EXITS 0, so this file reported nothing at
  // all for several passes rather than failing.
  //
  // The mounter's is `useCallback(() => …, [handle.store])`
  // (`chat-tile.tsx`'s `getDraftBlobBridgeSupported`), i.e. one identity for the
  // life of the mount. Matching it means matching BOTH halves: reading from the
  // store at resend time, and being stable across renders. The previous comment
  // here claimed to be "exactly the getter the mounter passes" while matching
  // only the first half, which is why the line read as correct.
  const getDraftBlobBridgeSupported = (): boolean =>
    handle.store.getState().draftBlobBridgeSupported;
  return renderHook(() =>
    useInitialChatHandoffDriver({
      handle,
      nodeId: CHAT_ID,
      scope: SCOPE,
      profileUserId: USER_ID,
      // Read from the store at the moment of the resend, never a boolean
      // captured at mount.
      getDraftBlobBridgeSupported,
      isQueueEditOpen,
    }),
  );
}

/** The content the resend actually dispatched, once it has gone out. */
async function dispatchedResendContent(
  handle: ChatSessionStoreHandle,
): Promise<JsonContent> {
  const sent = await waitFor(() => {
    const message = handle.store
      .getState()
      .pendingUserMessages.find((candidate) => candidate.messageId === "msg-1");
    if (message === undefined) {
      throw new Error("the seeded user message has not sent yet");
    }
    return message;
  });
  return sent.content;
}

let handles: ChatSessionStoreHandle[] = [];

beforeEach(() => {
  installFreshIndexedDb();
  useInitialChatHandoffStore.getState().resetForTests();
  useComposerDraftStore.setState({ drafts: {} });
  useWorktreeIntentStagingStore.getState().resetForTests();
  handles = [];
  resetDraftBlobTransportForTests();
  // `currentDraftBlobOwnerId()` reads `contextMetadata.userId` - NOT
  // `profile.userId`. Seeding the wrong one leaves the owner `null`, which
  // confirms nothing, which would make every by-hash assertion below pass
  // vacuously by inlining.
  signedInAs(USER_ID);
});

afterEach(() => {
  cleanup();
  for (const handle of handles) handle.dispose();
  handles = [];
  useInitialChatHandoffStore.getState().resetForTests();
  resetDraftBlobTransportForTests();
});

describe("initial-chat-handoff driver: legacy v3 (fully-inlined) resend", () => {
  it("sends via the FAST PATH - no hash to resolve, content goes out verbatim", () => {
    const content = b64ImageContent();
    registerWaitingChatHandoff(content);

    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);

    mountDriver(handle, () => false);

    // The driver's effect fires synchronously on mount (waitingChat +
    // snapshotLoaded + canAct) and the fast path needs no await: a fully-inlined
    // legacy document has no hash-only node, so `useSeededSendContent` returns
    // the recorded content in RENDER, without state and without an extra pass.
    // Asserted without `waitFor` on purpose - that is the property.
    const sentMessage = handle.store
      .getState()
      .pendingUserMessages.find((message) => message.messageId === "msg-1");
    expect(sentMessage).toBeDefined();
    if (sentMessage === undefined) {
      throw new Error("expected the seeded user message to have sent");
    }
    expect(sentMessage.content).toEqual(content);
    expect(handle.store.getState().pendingActions["cai-1"]).toBeDefined();

    // The handoff transitioned out of waitingChat into sending (about to be
    // consumed once the accepted action / message settles).
    const handoff = useInitialChatHandoffStore.getState().handoffs;
    const key = Object.keys(handoff)[0];
    expect(handoff[key]?.status).toBe("sending");
  });
});

/**
 * The resend's OWN gate. It is no longer a negotiated minor this hook reads for
 * itself: `chat.subscribe@1.12` moved the capability onto the live stream
 * (`ChatStreamClient.draftBlobBridgeSupported()`), which the chat tile hands in
 * as a getter, and the second condition is the host's confirmed custody of the
 * digest for THIS account.
 *
 * Every case below asserts the DISPATCHED CONTENT'S image node, because that is
 * the only thing that separates the two implementations. "A resend happened" is
 * true in all three, and an assertion that stopped there would keep passing if
 * the arm were deleted again - which is exactly how it came back missing from
 * the merge.
 */
describe("initial-chat-handoff driver: hash-first resend", () => {
  it("ships the resend HASH-ONLY when the bridge is supported and the digest is host-held", async () => {
    const hash = await putImage(pngBytes());
    const confirmed = await putDraftBlobs(
      HOST_ID,
      ACKING_BLOB_CLIENT,
      [hash],
      USER_ID,
    );
    // The precondition, asserted rather than assumed: if the upload silently
    // skipped this digest, the case below would inline and the failure would
    // read as a gate bug rather than a broken fixture.
    expect(confirmed).toEqual([hash]);
    registerWaitingChatHandoff(byHashImageDoc(hash));

    const handle = buildHandle(true);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, true);

    mountDriver(handle, () => false);

    const attrs = findImageAttrs(await dispatchedResendContent(handle));
    expect(attrs).not.toBeNull();
    expect(attrs?.hash).toBe(hash);
    // The whole point: the bytes did NOT cross the relay a second time.
    expect(attrs?.b64content).toBeUndefined();
  });

  it("INLINES the resend below the bridge - same document, same held digest, flag off", async () => {
    // The positive control for the case above, differing in ONE input. Without
    // it, "hash-only when supported" could be satisfied by a driver that never
    // inlines anything.
    const hash = await putImage(pngBytes());
    const confirmed = await putDraftBlobs(
      HOST_ID,
      ACKING_BLOB_CLIENT,
      [hash],
      USER_ID,
    );
    expect(confirmed).toEqual([hash]);
    registerWaitingChatHandoff(byHashImageDoc(hash));

    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);

    mountDriver(handle, () => false);

    const attrs = findImageAttrs(await dispatchedResendContent(handle));
    expect(attrs).not.toBeNull();
    expect(typeof attrs?.b64content).toBe("string");
    // `inlineHashOnlyImageBytes` DROPS the hash rather than carrying both - a
    // re-inlined node is indistinguishable on the wire from a fresh inline
    // paste, which is what makes an old host's ingest work unchanged.
    expect(attrs?.hash).toBeUndefined();
  });

  it("INLINES a digest the host does not hold, even with the bridge supported", async () => {
    // The flag is not sufficient on its own, and this is not a hypothetical
    // case: the handoff records the fully hash-only document, so it also names
    // images the CREATE inlined - digests the host was never given. Shipping one
    // of those bare because the stream could have carried it is a dangling hash.
    const hash = await putImage(pngBytes());
    registerWaitingChatHandoff(byHashImageDoc(hash));

    const handle = buildHandle(true);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, true);

    mountDriver(handle, () => false);

    const attrs = findImageAttrs(await dispatchedResendContent(handle));
    expect(attrs).not.toBeNull();
    expect(typeof attrs?.b64content).toBe("string");
    expect(attrs?.hash).toBeUndefined();
  });
});

describe("initial-chat-handoff driver: a returned draft meets a queue edit", () => {
  const RETURNED = textDoc("the returned queue edit");

  const RETURNED_STATE = {
    clientActionId: "returned-1",
    messageId: null,
    content: RETURNED,
    browserAnnotations: [],
    reason: "Your edit to a queued message was not saved.",
    displacedReason: "Your edit to a queued message was not saved.",
    reasonIsRemovedProfile: false,
    stated: false,
    worktreeIntent: null,
  } as const;

  function seedReturnedDraft(handle: ChatSessionStoreHandle): void {
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({
      failedSendRestoration: RETURNED_STATE,
    });
  }

  it("goes into an empty composer when no queue edit is open", () => {
    const handle = buildHandle(false);
    handles.push(handle);
    seedReturnedDraft(handle);

    mountDriver(handle, () => false);

    expect(
      JSON.stringify(useComposerDraftStore.getState().drafts[CHAT_ID]?.content),
    ).toContain("the returned queue edit");
    expect(handle.store.getState().failedSendRestoration).toBeNull();
    expect(
      handle.store.getState().lastCopyPrompts["returned-1"],
    ).toBeUndefined();
  });

  it("is kept as a last copy, and the composer left alone, while a queue edit is open", () => {
    const handle = buildHandle(false);
    handles.push(handle);
    seedReturnedDraft(handle);

    mountDriver(handle, () => true);

    const state = handle.store.getState();
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]).toBeUndefined();
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts["returned-1"]?.content).toEqual(RETURNED);
    expect(state.errorNotices.map((notice) => notice.code)).toEqual([
      SEND_NOT_RECORDED_NOTICE_CODE,
    ]);
  });

  const EDIT: QueueEditSession = {
    queueItemId: "queue-item-1",
    sessionId: "session-1",
  };

  /**
   * Two panes of one chat in one tree: the first edits a queued message with
   * the real hook, the second only runs the handoff driver, asking the same
   * question chat-tile's wiring asks. The edit hook comes AFTER the driver, so
   * its effect is the later one in the commit.
   */
  function renderPanes(
    initial: { readonly edit: QueueEditSession | null },
    handle: ChatSessionStoreHandle,
  ) {
    const getDraftBlobBridgeSupported = (): boolean => false;
    const isQueueEditOpen = (): boolean =>
      queueEditOpenForChat(HOST_ID, EPIC_ID, CHAT_ID);
    return renderHook(
      (props: { readonly edit: QueueEditSession | null }) => {
        useInitialChatHandoffDriver({
          handle,
          nodeId: CHAT_ID,
          scope: SCOPE,
          profileUserId: USER_ID,
          getDraftBlobBridgeSupported,
          isQueueEditOpen,
        });
        useQueueEditWorkspace({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          edit: props.edit,
          rowWorktreeIntent: null,
          seeded: null,
          binding: null,
          carriesWorktreeIntent: true,
          missingWorktreePaths: [],
        });
      },
      { initialProps: initial },
    );
  }

  function expectStatedNotAdopted(handle: ChatSessionStoreHandle): void {
    const state = handle.store.getState();
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]).toBeUndefined();
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts["returned-1"]?.content).toEqual(RETURNED);
  }

  it("is stated, not adopted, when another pane of the chat holds the edit", () => {
    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    renderPanes({ edit: EDIT }, handle);

    act(() => {
      handle.store.setState({ failedSendRestoration: RETURNED_STATE });
    });

    expectStatedNotAdopted(handle);
  });

  it("is stated, not adopted, when the edit begins in the same commit as the return", () => {
    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    const view = renderPanes({ edit: null }, handle);

    act(() => {
      view.rerender({ edit: EDIT });
      handle.store.setState({ failedSendRestoration: RETURNED_STATE });
    });

    expectStatedNotAdopted(handle);
  });

  it("is put in the chat's composer by neither of two drivers once one has stated it", () => {
    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    const getDraftBlobBridgeSupported = (): boolean => false;
    // The first driver stands in for the editing pane's view (an edit is open
    // there); the second sees none. That isolates the stale snapshot: the
    // second one's effect runs after the first has consumed the restoration it
    // was built from.
    renderHook(() => {
      useInitialChatHandoffDriver({
        handle,
        nodeId: CHAT_ID,
        scope: SCOPE,
        profileUserId: USER_ID,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => true,
      });
      useInitialChatHandoffDriver({
        handle,
        nodeId: CHAT_ID,
        scope: SCOPE,
        profileUserId: USER_ID,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => false,
      });
    });

    act(() => {
      handle.store.setState({ failedSendRestoration: RETURNED_STATE });
    });

    expectStatedNotAdopted(handle);
    expect(
      handle.store
        .getState()
        .errorNotices.filter(
          (notice) => notice.code === SEND_NOT_RECORDED_NOTICE_CODE,
        ),
    ).toHaveLength(1);
  });
});

describe("initial-chat-handoff driver: a whole source draft behind an accepted first send", () => {
  const SOURCE_ID = "whole-source";
  const SOURCE_CONTENT = textDoc("hello");

  function acceptedSend(): AcceptedChatAction {
    return {
      clientActionId: "cai-1",
      action: "send",
      queueItemId: null,
      checkpointId: null,
      revertArtifacts: null,
      interviewBlockId: null,
      interviewDeliveryRetry: null,
      messageId: "msg-1",
      acceptedAt: 1,
      confirmedByHost: true,
      restore: null,
      sender: null,
      settings: null,
      accountContext: null,
      deliveryPolicy: null,
      restoreWorktreeIntent: null,
      displayWorktreeIntent: null,
      connectionEpoch: 0,
    };
  }

  beforeEach(() => {
    resetLandingDraftRetirementsForTests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetLandingDraftRetirementsForTests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  function projectSource(content: JsonContent): boolean {
    const existing = wholeLandingDraft(SOURCE_ID);
    return useLandingDraftStore.getState().installLandingDraft({
      id: SOURCE_ID,
      replaceWholeDraft: existing,
      wholeDraftAnnotations: [],
      content,
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      composerMode: "chat",
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: false,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
  }

  function installSource(content: JsonContent): string {
    expect(projectSource(content)).toBe(true);
    const source = wholeLandingDraft(SOURCE_ID);
    if (source === undefined) throw new Error("expected the whole source");
    return wholeDraftSourceWitness(source);
  }

  function registerSourceHandoff(witness: string): void {
    const handoffs = useInitialChatHandoffStore.getState();
    handoffs.register({
      ...SCOPE,
      chatId: CHAT_ID,
      content: SOURCE_CONTENT,
      settings: SETTINGS,
      worktreeIntent: null,
      placement: null,
      messageId: "msg-1",
      clientActionId: "cai-1",
      createdAt: 1,
      sourceWholeDraftId: SOURCE_ID,
      sourceWholeDraftWitness: witness,
    });
    handoffs.markChatCreated(SCOPE, CHAT_ID);
    handoffs.markWaitingChat(SCOPE);
    handoffs.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
  }

  function mountAcceptedHandoff() {
    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({ acceptedActions: { "cai-1": acceptedSend() } });
    mountDriver(handle, () => false);
    return handle;
  }

  it("retires the unchanged source projected as a fresh row after the renderer restarts", async () => {
    const witness = installSource(SOURCE_CONTENT);
    registerSourceHandoff(witness);

    // A restarted renderer projects a new object for the same durable source.
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    expect(installSource(SOURCE_CONTENT)).toBe(witness);
    const handle = mountAcceptedHandoff();

    await waitFor(() =>
      expect(
        Object.keys(useInitialChatHandoffStore.getState().handoffs),
      ).toHaveLength(0),
    );
    expect(wholeLandingDraft(SOURCE_ID)).toBeUndefined();
    expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBe(USER_ID);
    expect(handle.store.getState().acceptedActions["cai-1"]).toBeUndefined();
  });

  it("keeps an edited source while consuming the accepted handoff", async () => {
    const witness = installSource(SOURCE_CONTENT);
    registerSourceHandoff(witness);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    const edited = textDoc("edited after Send");
    expect(installSource(edited)).not.toBe(witness);
    const handle = mountAcceptedHandoff();

    await waitFor(() =>
      expect(
        Object.keys(useInitialChatHandoffStore.getState().handoffs),
      ).toHaveLength(0),
    );
    expect(wholeLandingDraft(SOURCE_ID)?.content).toEqual(edited);
    expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBeUndefined();
    expect(handle.store.getState().acceptedActions["cai-1"]).toBeUndefined();
  });

  it.each([false, true])(
    "retires an arriving source with stale sending state %s, before the source becomes visible",
    (sawSending) => {
      const witness = installSource(SOURCE_CONTENT);
      registerSourceHandoff(witness);
      const sending = useInitialChatHandoffStore.getState().handoffs;
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      const handle = buildHandle(false);
      handles.push(handle);
      markSnapshotLoadedAndActable(handle, false);
      handle.store.setState({ acceptedActions: { "cai-1": acceptedSend() } });
      const tile = mountDriver(handle, () => false);
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toMatchObject([
        { status: "accepted", sourceWholeDraftWitness: witness },
      ]);
      expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBeUndefined();
      tile.unmount();

      const handoffKey = persistKey(STORE_KEYS.initialChatHandoff);
      const acceptedSnapshot = localStorage.getItem(handoffKey);
      if (acceptedSnapshot === null)
        throw new Error("expected persisted acceptance");
      useInitialChatHandoffStore.getState().resetForTests();
      if (sawSending)
        useInitialChatHandoffStore.setState({ handoffs: sending });
      localStorage.setItem(handoffKey, acceptedSnapshot);
      const otherScope = { ...SCOPE, epicId: "another-epic" };
      const handoffs = useInitialChatHandoffStore.getState();
      handoffs.register({
        ...otherScope,
        chatId: "another-chat",
        content: textDoc("another draft"),
        settings: SETTINGS,
        worktreeIntent: null,
        placement: null,
        clientActionId: "another-action",
        messageId: "another-message",
        createdAt: 2,
      });
      handoffs.markChatCreated(otherScope, "another-chat");
      handoffs.markFailed(SCOPE, "a refusal from the earlier attempt");
      expect(
        JSON.parse(localStorage.getItem(handoffKey) ?? "{}"),
      ).toMatchObject({
        state: {
          handoffs: {
            [initialChatHandoffKey(SCOPE)]: {
              status: "accepted",
              sourceWholeDraftWitness: witness,
            },
            [initialChatHandoffKey(otherScope)]: {
              status: "waitingProjection",
            },
          },
        },
      });

      const visible: string[] = [];
      const unsubscribe = useLandingDraftStore.subscribe((state) => {
        visible.push(...state.drafts.map((draft) => draft.id));
      });
      try {
        expect(projectSource(SOURCE_CONTENT)).toBe(false);
        expect(visible).not.toContain(SOURCE_ID);
      } finally {
        unsubscribe();
      }
      expect(wholeLandingDraft(SOURCE_ID)).toBeUndefined();
      expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBe(USER_ID);
      expect(
        JSON.parse(localStorage.getItem(handoffKey) ?? "{}"),
      ).toMatchObject({
        state: {
          handoffs: {
            [initialChatHandoffKey(SCOPE)]: { status: "sending" },
            [initialChatHandoffKey(otherScope)]: {
              status: "waitingProjection",
            },
          },
        },
      });
    },
  );

  it("holds the acceptance and the source while the retirement key cannot be written, then consumes both once it can", async () => {
    const witness = installSource(SOURCE_CONTENT);
    registerSourceHandoff(witness);

    const handle = buildHandle(false);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({ acceptedActions: { "cai-1": acceptedSend() } });
    const realSetItem = Storage.prototype.setItem.bind(window.localStorage);
    const blocked = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (isLandingDraftRetirementKey(key)) throw new Error("quota");
        realSetItem(key, value);
      });

    mountDriver(handle, () => false);

    // The durable obligation could not be written: nothing is consumed.
    expect(
      Object.keys(useInitialChatHandoffStore.getState().handoffs),
    ).toHaveLength(1);
    expect(handle.store.getState().acceptedActions["cai-1"]).toBeDefined();
    expect(wholeLandingDraft(SOURCE_ID)?.id).toBe(SOURCE_ID);
    expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBeUndefined();

    // The next projection can finish the durable obligation.
    blocked.mockRestore();
    act(() => {
      expect(projectSource(SOURCE_CONTENT)).toBe(false);
    });

    await waitFor(() =>
      expect(
        Object.keys(useInitialChatHandoffStore.getState().handoffs),
      ).toHaveLength(0),
    );
    expect(wholeLandingDraft(SOURCE_ID)).toBeUndefined();
    expect(pendingWholeLandingDraftDeleteOwner(SOURCE_ID)).toBe(USER_ID);
    expect(handle.store.getState().acceptedActions["cai-1"]).toBeUndefined();
  });
});
