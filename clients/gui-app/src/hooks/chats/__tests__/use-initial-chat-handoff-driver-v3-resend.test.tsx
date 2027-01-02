import {
  type ComposerWebLocks,
  installComposerWebLocks,
  removeComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { writePersistedDeliveryRestoreAck } from "@/lib/chats/delivery-restore-ack-persistence";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { OpeningIntentStreams } from "@/providers/opening-intent-streams";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";

import { useChatMessageDeliveryRestoreDriver } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  emitOpeningTurn,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import {
  buildAttachmentsFromJSONContent,
  extractPlainTextFromComposerJSONContent,
} from "@/lib/composer/tiptap-json-content";
import type {
  ChatMessageDeliveryState,
  ChatMessageDeliveryV142,
} from "@traycer/protocol/host/agent/gui/message-delivery";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import type { HostRpcRegistry } from "@/lib/host";
import {
  connectionChatAccessVerdict,
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import {
  showSentDraft,
  markSentDraftDelivered,
  sentDraftScope,
  saveSentDraftQueue,
  stopOpening,
  useInitialChatHandoffStore,
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  selectUnsettledFollowUps,
  type InitialChatHandoffScope,
  type TaskFollowUp,
} from "@/stores/epics/initial-chat-handoff-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import {
  putDraftBlobs,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { queueOpeningFollowUp } from "@/components/epic-canvas/renderers/chat-tile-opening";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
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
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type {
  MainDraftHandBack,
  returnDesktopDraftTake,
} from "@/lib/persist/landing-sends-port";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
  fileComputer,
  type DeviceFile,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import type { ChatFilesSupply } from "@/hooks/composer/use-supply-message-files";
import type { AuthService } from "@/lib/auth/auth-service";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import { messageFiles } from "@/lib/composer/message-files";
import { draftMirrorWriteSignal } from "@/lib/drafts/draft-mirror-write-lifetime";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-journal";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useUnsentMessages } from "@/hooks/chats/use-unsent-messages";
import {
  dropUnsentMessages,
  keepUnsentMessage,
  type UnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import { NO_FILES, sendableContent } from "@/lib/composer/message-files";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const hostSpine = vi.hoisted(() => ({
  contextUserId: null as string | null,
  auth: null as AuthService | null,
}));

/** Main's hand-back of a refused send, when a case stands one in. */
const mainHandBack = vi.hoisted(() => ({
  current: null as MainDraftHandBack | null,
}));

/** Main's release of a desktop draft take, and a composer that refuses a restore. */
const desktopRelease = vi.hoisted(() => ({
  take: vi.fn<typeof returnDesktopDraftTake>(),
  refuseRestore: false,
}));

vi.mock("@/stores/composer/composer-draft-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/composer/composer-draft-store")
    >();
  return {
    ...actual,
    restoreComposerDraft: (
      ...args: Parameters<typeof actual.restoreComposerDraft>
    ) =>
      desktopRelease.refuseRestore
        ? "refused"
        : actual.restoreComposerDraft(...args),
  };
});

vi.mock("@/lib/persist/landing-sends-port", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/persist/landing-sends-port")>();
  return {
    ...actual,
    returnDesktopDraftTake: desktopRelease.take,
    peekMainDraftHandBack: (messageId: string | null, actionId: string) =>
      mainHandBack.current ?? actual.peekMainDraftHandBack(messageId, actionId),
    consumeMainDraftHandBack: (messageId: string | null, actionId: string) =>
      mainHandBack.current ??
      actual.consumeMainDraftHandBack(messageId, actionId),
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    auth: hostSpine.auth,
    hostClient: { getRequestContextUserId: () => hostSpine.contextUserId },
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
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };
const HOST_ID = "host-v3-resend";
const USER_ID = "user-a";
const ACK_SCOPE = {
  accountId: USER_ID,
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
};

const SCOPE: InitialChatHandoffScope = {
  hostId: HOST_ID,
  userId: USER_ID,
  epicId: EPIC_ID,
};

/**
 * Acknowledge every `drafts.putBlob` via `requestWithOptions` because
 * uploads need the idempotency key and large-body budget.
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
    accessPublicationProtocolSupported: () => true,
    draftBlobBridgeSupported: () => bridgeSupported,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  });
}

function buildHandle(
  bridgeSupported: boolean,
  chatId: string,
): ChatSessionStoreHandle {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId,
    userId: USER_ID,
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
  };
  handle.store.setState({
    connectionStatus: "open",
    snapshotLoaded: true,
    access: { role: "owner", ownerUserId: USER_ID, canAct: true },
    chatRole: { kind: "bot" },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
    accessVerdictEpoch: handle.store.getState().connectionEpoch,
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
  registerWaitingHandoff(content, false);
}

function registerWaitingHandoff(
  content: JsonContent,
  opensNewTask: boolean,
): void {
  const store = useInitialChatHandoffStore.getState();
  store.register({
    ...SCOPE,
    chatId: CHAT_ID,
    content,
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask,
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
): void {
  mountDriverOn(
    handle,
    plainRestoreTarget(handle.epicId, CHAT_ID),
    isQueueEditOpen,
  );
}

function mountDriverOn(
  handle: ChatSessionStoreHandle,
  draftTarget: ChatRestoreDraftTarget,
  isQueueEditOpen: () => boolean,
): void {
  // Match the tile's stable getter and read the store at resend time.
  // A fresh identity retriggers the useSeededSend effect, whose setResolved
  // can loop until the worker dies without reporting a test failure.
  const getDraftBlobBridgeSupported = (): boolean =>
    handle.store.getState().draftBlobBridgeSupported;
  renderHook(() =>
    useInitialChatHandoffDriver({
      handle,
      nodeId: CHAT_ID,
      draftTarget,
      scope: SCOPE,
      profileUserId: USER_ID,
      supplyFiles: supplyWithNoComputer,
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
let locks: ComposerWebLocks;

beforeEach(async () => {
  installFreshIndexedDb();
  window.localStorage.clear();
  locks = installComposerWebLocks();
  // `currentDraftBlobOwnerId()` reads `contextMetadata.userId` - NOT
  // `profile.userId`. Seeding the wrong one leaves the owner `null`, which
  // confirms nothing, which would make every by-hash assertion below pass
  // vacuously by inlining.
  signedInAs(USER_ID);
  await useComposerDraftStore.persist.rehydrate();
  await locks.idle();
  useInitialChatHandoffStore.getState().resetForTests();
  useComposerDraftStore.setState({ drafts: {} });
  useWorktreeIntentStagingStore.getState().resetForTests();
  handles = [];
  resetDraftBlobTransportForTests();
  hostSpine.contextUserId = USER_ID;
});

afterEach(async () => {
  cleanup();
  for (const handle of handles) handle.dispose();
  writePersistedDeliveryRestoreAck(ACK_SCOPE, null);
  mainHandBack.current = null;
  desktopRelease.take.mockReset();
  desktopRelease.refuseRestore = false;
  handles = [];
  useInitialChatHandoffStore.getState().resetForTests();
  resetDraftBlobTransportForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  await locks.idle();
  removeComposerWebLocks();
});

describe("follow-ups queued during task creation", () => {
  it("dispatches only on the first chat after its initial message is acknowledged", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        {
          text: "follow-up",
          messageId: "follow-up-message",
          clientActionId: "follow-up-action",
        },
      ]);
    const first = buildHandle(false, CHAT_ID);
    const other = buildHandle(false, "another-chat");
    handles.push(first, other);
    markSnapshotLoadedAndActable(first, false);
    markSnapshotLoadedAndActable(other, false);
    const getDraftBlobBridgeSupported = (): boolean => false;
    const otherTarget = plainRestoreTarget(other.epicId, "another-chat");
    renderHook(() =>
      useInitialChatHandoffDriver({
        handle: other,
        nodeId: "another-chat",
        draftTarget: otherTarget,
        scope: SCOPE,
        profileUserId: USER_ID,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => false,
      }),
    );
    mountDriver(first, () => false);
    expect(first.store.getState().pendingUserMessages).toHaveLength(0);
    expect(other.store.getState().pendingUserMessages).toHaveLength(0);

    act(() => {
      first.store.setState({
        messages: [
          {
            role: "user",
            messageId: "msg-1",
            sender: { type: "user", userId: USER_ID },
            message: {
              kind: "user",
              content: textDoc("first message"),
              browserAnnotations: [],
            },
            timestamp: 1,
            sessionAnchor: null,
          },
        ],
      });
    });
    await waitFor(() => {
      expect(
        first.store
          .getState()
          .pendingUserMessages.map((message) => message.messageId),
      ).toEqual(["follow-up-message"]);
    });
    expect(first.store.getState().pendingUserMessages[0]?.content).toEqual(
      textDoc("follow-up"),
    );
    expect(other.store.getState().pendingUserMessages).toHaveLength(0);
  });
});

function openingDelivery(
  revision: number,
  state: ChatMessageDeliveryState,
): ChatMessageDeliveryV142 {
  return { messageId: "msg-1", revision, state, worktreeIntent: null };
}

function attachTwoFollowUps(): void {
  useInitialChatHandoffStore
    .getState()
    .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
      {
        text: "first queued",
        messageId: "queued-1",
        clientActionId: "queued-action-1",
      },
      {
        text: "second queued",
        messageId: "queued-2",
        clientActionId: "queued-action-2",
      },
    ]);
}

/** The first queued follow-up is one Main holds a desktop draft take for. */
function markFirstFollowUpDesktopDraft(): void {
  const [first, ...rest] = selectFollowUps();
  useInitialChatHandoffStore
    .getState()
    .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
      { ...first, desktopDraft: true },
      ...rest,
    ]);
}

function draftText(): string {
  const content =
    useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content;
  return content === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

describe("follow-ups queued under different account contexts", () => {
  const PERSONAL: AccountContext = { type: "PERSONAL" };
  const TEAM_A: AccountContext = { type: "TEAM", teamId: "team-a" };
  const TEAM_B: AccountContext = { type: "TEAM", teamId: "team-b" };

  afterEach(() => {
    useAccountContextStore.setState({ accountContext: PERSONAL });
  });

  it("sends each under the context it was queued with, old items under the handoff's, whatever the selector says at release", async () => {
    useAccountContextStore.setState({ accountContext: PERSONAL });
    useInitialChatHandoffStore.getState().register({
      ...SCOPE,
      chatId: CHAT_ID,
      content: textDoc("first message"),
      accountContext: PERSONAL,
      settings: SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "msg-1",
      clientActionId: "cai-1",
      createdAt: 1,
    });
    const store = useInitialChatHandoffStore.getState();
    store.markChatCreated(SCOPE, CHAT_ID);
    store.markWaitingChat(SCOPE);
    store.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    store.attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
      { text: "old", messageId: "q-old", clientActionId: "a-old" },
      {
        text: "team",
        messageId: "q-team",
        clientActionId: "a-team",
        accountContext: TEAM_A,
      },
    ]);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    mountDriver(handle, () => false);
    useAccountContextStore.setState({ accountContext: TEAM_B });

    act(() => {
      handle.store.setState({
        messageDelivery: openingDelivery(2, {
          phase: "started",
          turnId: "turn-1",
          assistantMessageId: "assistant-1",
        }),
      });
    });

    await waitFor(() =>
      expect(
        handle.store
          .getState()
          .pendingUserMessages.map((m) => [m.messageId, m.accountContext]),
      ).toEqual([
        ["q-old", PERSONAL],
        ["q-team", TEAM_A],
      ]),
    );
  });
});

describe("follow-ups waiting for the first message's delivery", () => {
  it("holds both messages while pending, then sends them once preparing", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    attachTwoFollowUps();
    markFirstFollowUpDesktopDraft();
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    mountDriver(handle, () => false);
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
    act(() => {
      handle.store.setState({
        messageDelivery: openingDelivery(2, { phase: "preparing" }),
      });
    });
    await waitFor(() =>
      expect(
        handle.store
          .getState()
          .pendingUserMessages.map((message) => message.messageId),
      ).toEqual(["queued-1", "queued-2"]),
    );
    const [first, second] = handle.store.getState().pendingUserMessages;
    expect(first.restore?.draftDeliveries).toEqual([]);
    expect(second.restore?.draftDeliveries).toBeUndefined();
  });

  it("recovers the first chat's queue before unfinished input when another chat registers", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    attachTwoFollowUps();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, textDoc("unfinished input"), null);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    mountDriver(handle, () => false);
    act(() => {
      expect(
        registerInitialChatHandoff({
          ...SCOPE,
          chatId: "another-chat",
          content: textDoc("another opening"),
          settings: SETTINGS,
          worktreeIntent: null,
          placement: null,
          opensNewTask: false,
          messageId: "another-message",
          clientActionId: "another-action",
          createdAt: 2,
        }),
      ).toBe(true);
    });
    await waitFor(() =>
      expect(draftText()).toBe("first queued\nsecond queued\nunfinished input"),
    );
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs)[0]?.chatId,
    ).toBe("another-chat");
  });

  it("returns the queue ahead of unfinished input on withdrawal, then the host restorer prepends the original", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    attachTwoFollowUps();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, textDoc("unfinished input"), null);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    mountDriver(handle, () => false);
    act(() => {
      handle.store.setState({
        messageDelivery: openingDelivery(2, {
          phase: "withdrawn",
          code: "MESSAGE_START_INTERRUPTED",
          reason: "Not started",
          missingHashes: [],
          restore: { content: textDoc("first message") },
          restoreClaimed: false,
        }),
      });
    });
    await waitFor(() =>
      expect(draftText()).toBe("first queued\nsecond queued\nunfinished input"),
    );
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
    const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
    renderHook(() =>
      useChatMessageDeliveryRestoreDriver({
        waitingForFollowUps: false,
        handle,
        draftTarget,
        profileUserId: USER_ID,
      }),
    );
    await waitFor(() =>
      expect(draftText()).toBe(
        "first message\nfirst queued\nsecond queued\nunfinished input",
      ),
    );
  });

  describe("when a desktop-draft follow-up cannot be sent", () => {
    function holdUnsendableDesktopDraft(): void {
      registerWaitingChatHandoff(textDoc("first message"));
      useInitialChatHandoffStore
        .getState()
        .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
      attachTwoFollowUps();
      markFirstFollowUpDesktopDraft();
      const handle = buildHandle(false, CHAT_ID);
      handles.push(handle);
      markSnapshotLoadedAndActable(handle, false);
      handle.store.setState({
        sendSeededUserMessage: () => null,
        messageDelivery: openingDelivery(1, { phase: "pending" }),
      });
      mountDriver(handle, () => false);
      act(() => {
        handle.store.setState({
          messageDelivery: openingDelivery(2, {
            phase: "started",
            turnId: "turn-1",
            assistantMessageId: "assistant-1",
          }),
        });
      });
    }

    it("returns Main's take for that follow-up once the composer holds its words", async () => {
      holdUnsendableDesktopDraft();

      await waitFor(() =>
        expect(draftText()).toBe("first queued\nsecond queued"),
      );
      expect(desktopRelease.take).toHaveBeenCalledTimes(1);
      expect(desktopRelease.take).toHaveBeenCalledWith(
        {
          hostId: HOST_ID,
          accountId: USER_ID,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
        },
        "queued-1",
        { clientActionId: "queued-action-1", savedHandBack: true },
      );
    });

    it("keeps the queue as it was, and releases nothing, while the composer refuses the restore", () => {
      desktopRelease.refuseRestore = true;
      holdUnsendableDesktopDraft();

      expect(selectFollowUps()).toEqual([
        {
          text: "first queued",
          messageId: "queued-1",
          clientActionId: "queued-action-1",
          desktopDraft: true,
        },
        {
          text: "second queued",
          messageId: "queued-2",
          clientActionId: "queued-action-2",
        },
      ]);
      expect(draftText()).toBe("");
      expect(desktopRelease.take).not.toHaveBeenCalled();
    });
  });

  it("restores queued follow-ups ahead of unfinished input when the first send is refused", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    attachTwoFollowUps();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, textDoc("unfinished input"), null);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    mountDriver(handle, () => false);
    act(() => {
      handle.store.setState({
        failedSendRestoration: {
          clientActionId: "cai-1",
          messageId: "msg-1",
          content: textDoc("first message"),
          browserAnnotations: [],
          reason: "Refused",
          displacedReason: "Refused",
          reasonIsRemovedProfile: false,
          stated: false,
          worktreeIntent: null,
        },
      });
    });
    await waitFor(() =>
      expect(draftText()).toBe(
        "first message\nfirst queued\nsecond queued\nunfinished input",
      ),
    );
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
  });
});

describe("initial-chat-handoff driver: legacy v3 (fully-inlined) resend", () => {
  it("sends via the FAST PATH - no hash to resolve, content goes out verbatim", () => {
    const content = b64ImageContent();
    registerWaitingChatHandoff(content);

    const handle = buildHandle(false, CHAT_ID);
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

describe("initial-chat-handoff driver: a handoff finishes only as the account that registered it", () => {
  it("does not send while the host's context is another account's, and sends as the owner under its own", () => {
    registerWaitingChatHandoff(textDoc("hello"));
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);

    hostSpine.contextUserId = "user-other";
    mountDriver(handle, () => false);
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);

    hostSpine.contextUserId = USER_ID;
    cleanup();
    mountDriver(handle, () => false);
    expect(
      handle.store.getState().pendingUserMessages.map((m) => m.sender),
    ).toEqual([{ type: "user", userId: USER_ID }]);
  });
});

/**
 * Hash-only resend requires live stream bridge support and confirmation
 * that the host holds the digest for this account. Check the dispatched
 * image encoding because either path sends the message.
 */
describe("initial-chat-handoff driver: hash-first resend", () => {
  it("ships the resend HASH-ONLY when the bridge is supported and the digest is host-held", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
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

    const handle = buildHandle(true, CHAT_ID);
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
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const confirmed = await putDraftBlobs(
      HOST_ID,
      ACKING_BLOB_CLIENT,
      [hash],
      USER_ID,
    );
    expect(confirmed).toEqual([hash]);
    registerWaitingChatHandoff(byHashImageDoc(hash));

    const handle = buildHandle(false, CHAT_ID);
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
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    registerWaitingChatHandoff(byHashImageDoc(hash));

    const handle = buildHandle(true, CHAT_ID);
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
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    seedReturnedDraft(handle);

    mountDriver(handle, () => false);

    expect(
      JSON.stringify(
        useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content,
      ),
    ).toContain("the returned queue edit");
    expect(handle.store.getState().failedSendRestoration).toBeNull();
    expect(
      handle.store.getState().lastCopyPrompts["returned-1"],
    ).toBeUndefined();
  });

  it("is kept as a last copy, and the composer left alone, while a queue edit is open", () => {
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    seedReturnedDraft(handle);

    mountDriver(handle, () => true);

    const state = handle.store.getState();
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)],
    ).toBeUndefined();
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
    const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
    return renderHook(
      (props: { readonly edit: QueueEditSession | null }) => {
        const waitingForFollowUps = useInitialChatHandoffDriver({
          handle,
          nodeId: CHAT_ID,
          draftTarget,
          scope: SCOPE,
          profileUserId: USER_ID,
          supplyFiles: supplyWithNoComputer,
          getDraftBlobBridgeSupported,
          isQueueEditOpen,
        });
        useChatMessageDeliveryRestoreDriver({
          handle,
          draftTarget,
          profileUserId: USER_ID,
          waitingForFollowUps,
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
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)],
    ).toBeUndefined();
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts["returned-1"]?.content).toEqual(RETURNED);
  }

  it("releases a withdrawn opening's queued words when the queue edit closes", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    attachTwoFollowUps();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, textDoc("unfinished input"), null);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    const view = renderPanes({ edit: EDIT }, handle);
    act(() => {
      handle.store.setState({
        messageDelivery: openingDelivery(2, {
          phase: "withdrawn",
          code: "MESSAGE_START_INTERRUPTED",
          reason: "Not started",
          missingHashes: [],
          restore: { content: textDoc("first message") },
          restoreClaimed: false,
        }),
      });
    });
    expect(draftText()).toBe("unfinished input");
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
    view.rerender({ edit: null });
    await waitFor(() =>
      expect(draftText()).toBe(
        "first message\nfirst queued\nsecond queued\nunfinished input",
      ),
    );
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
  });

  it("is stated, not adopted, when another pane of the chat holds the edit", () => {
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    renderPanes({ edit: EDIT }, handle);

    act(() => {
      handle.store.setState({ failedSendRestoration: RETURNED_STATE });
    });

    expectStatedNotAdopted(handle);
  });

  it("is stated, not adopted, when the edit begins in the same commit as the return", () => {
    const handle = buildHandle(false, CHAT_ID);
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
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    const getDraftBlobBridgeSupported = (): boolean => false;
    // The first driver stands in for the editing pane's view (an edit is open
    // there); the second sees none. That isolates the stale snapshot: the
    // second one's effect runs after the first has consumed the restoration it
    // was built from.
    const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
    renderHook(() => {
      useInitialChatHandoffDriver({
        handle,
        nodeId: CHAT_ID,
        draftTarget,
        scope: SCOPE,
        profileUserId: USER_ID,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => true,
      });
      useInitialChatHandoffDriver({
        handle,
        nodeId: CHAT_ID,
        draftTarget,
        scope: SCOPE,
        profileUserId: USER_ID,
        supplyFiles: supplyWithNoComputer,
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

describe("initial-chat-handoff driver: a refused opening's follow-ups and Main's hand-back", () => {
  const REFUSED = {
    clientActionId: "cai-1",
    messageId: "msg-1",
    content: textDoc("first message"),
    browserAnnotations: [],
    reason: "Refused",
    displacedReason: "Refused",
    reasonIsRemovedProfile: false,
    stated: false,
    worktreeIntent: null,
  } as const;

  function refuseOpeningWithFollowUps(): ChatSessionStoreHandle {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    attachTwoFollowUps();
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    return handle;
  }

  it("keeps rich follow-ups in order after the prompt Main handed back into the shown slot", () => {
    const handle = refuseOpeningWithFollowUps();
    const [first, second] = selectFollowUps();
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        first,
        { ...second, text: "look at readme.md", content: MENTION_FOLLOW_UP },
      ]);
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, textDoc("first message"), null);
    const returnedId =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.draftId;
    if (returnedId === undefined || returnedId === null) {
      throw new Error("expected a returned row");
    }
    mainHandBack.current = {
      outcome: "slot",
      returnedTo: {
        address: {
          kind: "chat-composer",
          key: stampDraftKey(USER_ID, chatDraftKey(ADDRESS)),
        },
        draftId: returnedId,
      },
      holdsReturn: true,
    };
    mountDriver(handle, () => false);

    act(() => {
      handle.store.setState({ failedSendRestoration: REFUSED });
    });

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content
        .content,
    ).toEqual([
      ...(textDoc("first message").content ?? []),
      ...(textDoc("first queued").content ?? []),
      ...(MENTION_FOLLOW_UP.content ?? []),
    ]);
    expect(handle.store.getState().failedSendRestoration).toBeNull();
    expect(selectFollowUps()).toEqual([]);
  });

  it("acknowledges nothing and writes nothing twice while the handoff will not release the follow-ups, then settles once it does", async () => {
    const handle = refuseOpeningWithFollowUps();
    const { attachFollowUps } = useInitialChatHandoffStore.getState();
    useInitialChatHandoffStore.setState({ attachFollowUps: () => false });
    mountDriver(handle, () => false);

    act(() => {
      handle.store.setState({ failedSendRestoration: REFUSED });
    });
    const written = "first message\nfirst queued\nsecond queued";
    await waitFor(() => expect(draftText()).toBe(written));
    expect(handle.store.getState().failedSendRestoration).not.toBeNull();
    expect(selectFollowUps()).toHaveLength(2);

    act(() => {
      handle.store.setState({ acceptedActions: {} });
    });
    expect(draftText()).toBe(written);
    expect(handle.store.getState().failedSendRestoration).not.toBeNull();

    useInitialChatHandoffStore.setState({ attachFollowUps });
    act(() => {
      handle.store.setState({ acceptedActions: {} });
    });
    await waitFor(() =>
      expect(handle.store.getState().failedSendRestoration).toBeNull(),
    );
    expect(draftText()).toBe(written);
    expect(selectFollowUps()).toEqual([]);
  });

  it("holds only the restoration while a queue edit is open: the opening still goes out, and the prompt lands when the edit closes", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    attachTwoFollowUps();
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    const editOpen = (): boolean => true;
    const editClosed = (): boolean => false;
    const getDraftBlobBridgeSupported = (): boolean => false;
    const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
    const view = renderHook(
      (props: { readonly isQueueEditOpen: () => boolean }) =>
        useInitialChatHandoffDriver({
          handle,
          nodeId: CHAT_ID,
          draftTarget,
          scope: SCOPE,
          profileUserId: USER_ID,
          supplyFiles: supplyWithNoComputer,
          getDraftBlobBridgeSupported,
          isQueueEditOpen: props.isQueueEditOpen,
        }),
      { initialProps: { isQueueEditOpen: editOpen } },
    );

    act(() => {
      handle.store.setState({
        failedSendRestoration: {
          ...REFUSED,
          clientActionId: "returned-1",
          messageId: null,
          content: textDoc("returned words"),
        },
      });
    });

    await waitFor(() =>
      expect(
        handle.store
          .getState()
          .pendingUserMessages.map((message) => message.messageId),
      ).toContain("msg-1"),
    );
    expect(draftText()).toBe("");
    expect(handle.store.getState().failedSendRestoration).not.toBeNull();

    view.rerender({ isQueueEditOpen: editClosed });
    await waitFor(() => expect(draftText()).toBe("returned words"));
    expect(handle.store.getState().failedSendRestoration).toBeNull();
  });
});

describe("initial-chat-handoff driver: a follow-up that cannot be sent meets a queue edit", () => {
  it("keeps the follow-ups on the handoff while a queue edit is open, and puts them in the composer once when the edit closes", () => {
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        {
          text: "queued words",
          messageId: "queued-1",
          clientActionId: "queued-action-1",
        },
      ]);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    let editOpen = true;
    mountDriver(handle, () => editOpen);

    // The opening is accepted; the follow-up's send does not go out.
    act(() => {
      handle.store.setState({
        sendSeededUserMessage: () => null,
        messages: [
          {
            role: "user",
            messageId: "msg-1",
            sender: { type: "user", userId: USER_ID },
            message: {
              kind: "user",
              content: textDoc("first message"),
              browserAnnotations: [],
            },
            timestamp: 1,
            sessionAnchor: null,
          },
        ],
      });
    });

    expect(draftText()).toBe("");
    expect(selectFollowUps().map((item) => item.messageId)).toEqual([
      "queued-1",
    ]);

    editOpen = false;
    act(() => {
      useWorktreeIntentStagingStore.setState({});
    });

    expect(draftText()).toBe("queued words");
    expect(selectFollowUps()).toEqual([]);
  });
});

describe("initial-chat-handoff driver: a reconnect between the render that saw access and its effect", () => {
  it("sends the seeded message only after the new connection's snapshot grants access", () => {
    registerWaitingChatHandoff(textDoc("first message"));
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    const getDraftBlobBridgeSupported = (): boolean => false;
    const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
    let reconnected = false;
    renderHook(() => {
      useInitialChatHandoffDriver({
        handle,
        nodeId: CHAT_ID,
        draftTarget,
        scope: SCOPE,
        profileUserId: USER_ID,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => false,
      });
      const granted = useStore(
        handle.store,
        (state) =>
          state.snapshotLoaded &&
          connectionChatAccessVerdict(state).kind === "allowed",
      );
      // The layout phase of the commit that drew the grant: after the render
      // the driver's effect was scheduled from, before that effect runs.
      useLayoutEffect(() => {
        if (!granted || reconnected) return;
        reconnected = true;
        handle.store.setState({
          connectionEpoch: handle.store.getState().connectionEpoch + 1,
        });
      }, [granted]);
    });

    act(() => {
      markSnapshotLoadedAndActable(handle, false);
    });

    expect(reconnected).toBe(true);
    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);

    act(() => {
      handle.store.setState({
        accessVerdictEpoch: handle.store.getState().connectionEpoch,
      });
    });

    expect(
      handle.store
        .getState()
        .pendingUserMessages.map((message) => message.messageId),
    ).toEqual(["msg-1"]);
  });
});

describe("initial-chat-handoff driver: follow-up delivery policy and unready task snapshot", () => {
  function buildRecordingHandle(
    sent: ChatSubscribeClientFrame[],
    steerProtocolSupported: boolean,
  ): ChatSessionStoreHandle {
    const handle = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: HOST_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      userId: USER_ID,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => ({
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => steerProtocolSupported,
        accessPublicationProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      }),
    });
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    handle.store.setState({ steerProtocolSupported });
    return handle;
  }

  it("dispatches Focused-view follow-ups with after_safe_point when steering is supported and Detailed/legacy follow-ups with after_turn", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    const store = useInitialChatHandoffStore.getState();
    store.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    store.attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
      {
        text: "steer me",
        messageId: "follow-steer",
        clientActionId: "action-steer",
        deliveryPolicy: "after_safe_point",
      },
      {
        text: "queue me",
        messageId: "follow-queue",
        clientActionId: "action-queue",
        deliveryPolicy: "after_turn",
      },
      {
        text: "legacy queue",
        messageId: "follow-legacy",
        clientActionId: "action-legacy",
      },
    ]);
    const sent: ChatSubscribeClientFrame[] = [];
    const handle = buildRecordingHandle(sent, true);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    mountDriver(handle, () => false);
    expect(sent).toEqual([]);

    act(() => {
      handle.store.setState({
        messageDelivery: openingDelivery(2, {
          phase: "started",
          turnId: "turn-1",
          assistantMessageId: "assistant-1",
        }),
      });
    });

    await waitFor(() => expect(sent).toHaveLength(3));
    expect(
      sent.map((frame) =>
        frame.kind === "send" ? [frame.messageId, frame.deliveryPolicy] : null,
      ),
    ).toEqual([
      ["follow-steer", "after_safe_point"],
      ["follow-queue", "after_turn"],
      ["follow-legacy", "after_turn"],
    ]);
  });

  it("downgrades Focused-view follow-ups to after_turn on an allowed session reporting steerProtocolSupported: false", async () => {
    registerWaitingChatHandoff(textDoc("first message"));
    const store = useInitialChatHandoffStore.getState();
    store.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    store.attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
      {
        text: "steer requested pre-live",
        messageId: "follow-steer",
        clientActionId: "action-steer",
        deliveryPolicy: "after_safe_point",
      },
    ]);
    const sent: ChatSubscribeClientFrame[] = [];
    const handle = buildRecordingHandle(sent, false);
    handle.store.setState({
      messageDelivery: openingDelivery(1, {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      }),
    });
    mountDriver(handle, () => false);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "send",
      deliveryPolicy: "after_turn",
    });
  });

  it("preserves the access gate on a legacy 1.4 snapshot lacking personWriteRefusal and messageDelivery", () => {
    registerWaitingChatHandoff(textDoc("first message"));
    const store = useInitialChatHandoffStore.getState();
    store.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
    store.attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
      {
        text: "steer requested pre-live",
        messageId: "follow-steer",
        clientActionId: "action-steer",
        deliveryPolicy: "after_safe_point",
      },
    ]);
    const sent: ChatSubscribeClientFrame[] = [];
    const streamCallbacksRef: { current: ChatStreamCallbacks | null } = {
      current: null,
    };
    const handle = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: HOST_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      userId: USER_ID,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
        streamCallbacksRef.current = nextCallbacks;
        return {
          sendAction: (frame) => {
            sent.push(frame);
          },
          sameTurnSteeringProtocolSupported: () => false,
          accessPublicationProtocolSupported: () => false,
          draftBlobBridgeSupported: () => false,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        };
      },
    });
    handles.push(handle);
    mountDriver(handle, () => false);

    const streamCallbacks = streamCallbacksRef.current;
    if (streamCallbacks === null) throw new Error("expected stream callbacks");
    act(() => {
      streamCallbacks.onConnectionStatus("open", null, null, null);
      streamCallbacks.onSnapshot({
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        snapshot: {
          chat: {
            id: CHAT_ID,
            parentId: null,
            userId: USER_ID,
            hostId: HOST_ID,
            title: "Legacy 1.4 Chat",
            createdAt: 1,
            updatedAt: 1,
            isTitleEditedByUser: false,
            settings: null,
            activeSessionChain: null,
            claudePendingWakes: [],
            messages: [
              {
                role: "user",
                messageId: "msg-1",
                sender: { type: "user", userId: USER_ID },
                message: {
                  kind: "user",
                  content: textDoc("first message"),
                  browserAnnotations: [],
                },
                timestamp: 1,
                sessionAnchor: null,
              },
            ],
            events: [],
            archivedAt: null,
            pinnedUserProviderHandle: null,
          },
          access: { role: "owner", ownerUserId: USER_ID, canAct: true },
          runStatus: "idle",
          activeTurn: null,
          queue: { status: "idle", items: [] },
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
          pendingFallback: undefined,
          pendingReturn: undefined,
        },
      });
    });

    expect(connectionChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "unavailable",
      reason: "missing-chat-facts",
    });
    expect(sent).toEqual([]);
    expect(selectFollowUps().map((item) => item.messageId)).toEqual([
      "follow-steer",
    ]);
  });

  it("does not resend settled follow-ups when clearing held follow-ups fails and later retries clear or consumes on task readiness", async () => {
    registerInitialChatHandoff({
      ...SCOPE,
      chatId: CHAT_ID,
      content: textDoc("first message"),
      settings: SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "msg-1",
      clientActionId: "cai-1",
      createdAt: 1,
    });
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        {
          text: "steer before task snapshot",
          messageId: "follow-steer",
          clientActionId: "action-steer",
          deliveryPolicy: "after_safe_point",
        },
      ]);
    const realAttach = useInitialChatHandoffStore.getState().attachFollowUps;
    let refusedClearCalls = 0;
    const attachSpy = vi.fn<typeof realAttach>(
      (scope, chatId, messageId, followUps) => {
        if (followUps.length === 0) {
          refusedClearCalls += 1;
          return false;
        }
        return realAttach(scope, chatId, messageId, followUps);
      },
    );
    useInitialChatHandoffStore.setState({ attachFollowUps: attachSpy });
    try {
      const sent: ChatSubscribeClientFrame[] = [];
      const handle = buildRecordingHandle(sent, true);
      handle.store.setState({
        messageDelivery: openingDelivery(1, { phase: "pending" }),
      });
      const epicHandle = openStoreForTestAtHost(
        {
          epicId: EPIC_ID,
          userId: USER_ID,
          factories: silentLaneFactories(),
          writeCommand: null,
        },
        HOST_ID,
      );
      const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
      const getDraftBlobBridgeSupported = (): boolean => false;
      renderHook(
        () =>
          useInitialChatHandoffDriver({
            handle,
            nodeId: CHAT_ID,
            draftTarget,
            scope: SCOPE,
            profileUserId: USER_ID,
            supplyFiles: supplyWithNoComputer,
            getDraftBlobBridgeSupported,
            isQueueEditOpen: () => false,
          }),
        {
          wrapper: (props: { readonly children: ReactNode }) => (
            <EpicSessionContext value={epicHandle}>
              {props.children}
            </EpicSessionContext>
          ),
        },
      );

      act(() => {
        handle.store.setState({
          messageDelivery: openingDelivery(2, {
            phase: "started",
            turnId: "turn-1",
            assistantMessageId: "assistant-1",
          }),
        });
      });

      await waitFor(() => expect(sent).toHaveLength(1));
      expect(refusedClearCalls).toBe(1);
      const heldAfterFailure = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        SCOPE,
      );
      expect(
        heldAfterFailure?.followUps?.map((item) => item.messageId),
      ).toEqual(["follow-steer"]);
      expect(
        selectUnsettledFollowUps(
          useInitialChatHandoffStore.getState(),
          heldAfterFailure,
        ),
      ).toEqual([]);

      // Another driver pass while the task snapshot is still unready retries
      // only the clear without dispatching a duplicate frame.
      act(() => {
        handle.store.setState({ acceptedActions: {} });
      });
      await waitFor(() => expect(refusedClearCalls).toBe(2));
      expect(sent).toHaveLength(1);

      // Once taskReady flips true, the handoff is consumed with still one frame.
      act(() => {
        epicHandle.store.setState({ snapshotLoaded: true });
      });
      await waitFor(() =>
        expect(
          selectInitialChatHandoff(
            useInitialChatHandoffStore.getState(),
            SCOPE,
          ),
        ).toBeNull(),
      );
      expect(sent).toHaveLength(1);
      expect(
        useInitialChatHandoffStore.getState().settledFollowUpIds.size,
      ).toBe(0);
      epicHandle.dispose();
    } finally {
      useInitialChatHandoffStore.setState({ attachFollowUps: realAttach });
    }
  });

  it("settles and clears follow-ups on started even while an unready task snapshot holds the opening record", async () => {
    registerInitialChatHandoff({
      ...SCOPE,
      chatId: CHAT_ID,
      content: textDoc("first message"),
      settings: SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "msg-1",
      clientActionId: "cai-1",
      createdAt: 1,
    });
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        {
          text: "steer before task snapshot",
          messageId: "follow-steer",
          clientActionId: "action-steer",
          deliveryPolicy: "after_safe_point",
        },
      ]);
    const sent: ChatSubscribeClientFrame[] = [];
    const handle = buildRecordingHandle(sent, true);
    handle.store.setState({
      messageDelivery: openingDelivery(1, { phase: "pending" }),
    });
    const epicHandle = openStoreForTestAtHost(
      {
        epicId: EPIC_ID,
        userId: USER_ID,
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      HOST_ID,
    );
    const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
    const getDraftBlobBridgeSupported = (): boolean => false;
    renderHook(
      () =>
        useInitialChatHandoffDriver({
          handle,
          nodeId: CHAT_ID,
          draftTarget,
          scope: SCOPE,
          profileUserId: USER_ID,
          supplyFiles: supplyWithNoComputer,
          getDraftBlobBridgeSupported,
          isQueueEditOpen: () => false,
        }),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <EpicSessionContext value={epicHandle}>
            {props.children}
          </EpicSessionContext>
        ),
      },
    );
    expect(epicHandle.store.getState().snapshotLoaded).toBe(false);
    expect(sent).toEqual([]);

    act(() => {
      handle.store.setState({
        messageDelivery: openingDelivery(2, {
          phase: "started",
          turnId: "turn-1",
          assistantMessageId: "assistant-1",
        }),
      });
    });

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "send",
      messageId: "follow-steer",
      deliveryPolicy: "after_safe_point",
    });
    // Opening record stays for the canvas/sidebar until the task snapshot loads,
    // with its follow-ups already cleared so later sends stop waiting behind them.
    const held = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      SCOPE,
    );
    expect(held?.messageId).toBe("msg-1");
    expect(held?.followUps).toEqual([]);

    act(() => {
      epicHandle.store.setState({ snapshotLoaded: true });
    });

    await waitFor(() =>
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE),
      ).toBeNull(),
    );
    epicHandle.dispose();
  });
});

function selectFollowUps() {
  return (
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
      ?.followUps ?? []
  );
}

/**
 * The create the landing composer saved before dispatch, built through the wire
 * schema so the saved request is one the host would accept.
 */
function openingRequest() {
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "first message",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "todo",
      createdAt: 1,
      updatedAt: 1,
      createdBy: USER_ID,
      version: "2.0.0",
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: CHAT_ID,
      parentId: null,
      hostId: HOST_ID,
      title: "New chat",
      worktreeIntent: null,
      initialMessage: {
        messageId: "msg-1",
        clientActionId: "cai-1",
        content: textDoc("first message"),
        sender: { type: "user", userId: USER_ID },
        settings: SETTINGS,
        accountContext: { type: "PERSONAL" },
      },
    },
  });
}

/**
 * An opening whose create answer was lost: no intent ID is held, so only the
 * chat's own delivery view can say what became of the first message.
 */
function registerLostAnswerHandoff(committed: boolean): void {
  const store = useInitialChatHandoffStore.getState();
  registerInitialChatHandoff({
    ...SCOPE,
    chatId: CHAT_ID,
    content: textDoc("first message"),
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "msg-1",
    clientActionId: "cai-1",
    createdAt: 1,
    opening: {
      draftId: "draft-lost-answer",
      request: openingRequest(),
      intent: null,
      committed,
    },
  });
  store.markChatCreated(SCOPE, CHAT_ID);
  store.markWaitingChat(SCOPE);
  if (committed) store.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
}

const OPENING_CHAT = {
  userId: USER_ID,
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
};
const MENTION_FOLLOW_UP: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "look at " },
        { type: "mention", attrs: { id: "file-1", label: "readme.md" } },
      ],
    },
  ],
};

/** What the opening chat's composer submits while the first message is on its way. */
function queueFromComposer(content: JsonContent): boolean | Promise<boolean> {
  return queueOpeningFollowUp(
    OPENING_CHAT,
    {
      content,
      files: NO_FILES,
      contentText: extractPlainTextFromComposerJSONContent(content),
      attachments: buildAttachmentsFromJSONContent(content),
      settings: SETTINGS,
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: [] },
      restartConfirmed: false,
    },
    false,
  );
}

function mountReceiptDrivers(
  handle: ChatSessionStoreHandle,
  profileUserId: string,
) {
  const getDraftBlobBridgeSupported = (): boolean => false;
  const draftTarget = plainRestoreTarget(handle.epicId, CHAT_ID);
  return renderHook(
    (props: { readonly profileUserId: string }) => {
      const paused = useInitialChatHandoffDriver({
        handle,
        nodeId: CHAT_ID,
        draftTarget,
        scope: SCOPE,
        profileUserId: props.profileUserId,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => false,
      });
      useChatMessageDeliveryRestoreDriver({
        waitingForFollowUps: paused,
        handle,
        draftTarget,
        profileUserId: props.profileUserId,
      });
    },
    { initialProps: { profileUserId } },
  );
}

const STARTED: ChatMessageDeliveryState = {
  phase: "started",
  turnId: "turn-1",
  assistantMessageId: "assistant-1",
};

describe("an opening whose create answer was lost", () => {
  it("sends no opening message on reconnect while the create is uncommitted", () => {
    registerLostAnswerHandoff(false);
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    mountDriver(handle, () => false);

    expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.status,
    ).toBe("waitingChat");
  });

  describe("committed by receipt, with no intent", () => {
    it.each<{
      readonly label: string;
      readonly delivery: ChatMessageDeliveryV142 | null;
    }>([
      { label: "no delivery view", delivery: null },
      {
        label: "another message's started delivery",
        delivery: {
          messageId: "another-message",
          revision: 1,
          state: STARTED,
          worktreeIntent: null,
        },
      },
      {
        label: "this message still pending",
        delivery: openingDelivery(1, { phase: "pending" }),
      },
    ])("keeps both follow-ups held with $label", async ({ delivery }) => {
      registerLostAnswerHandoff(true);
      attachTwoFollowUps();
      const handle = buildHandle(false, CHAT_ID);
      handles.push(handle);
      markSnapshotLoadedAndActable(handle, false);
      handle.store.setState({ messageDelivery: delivery });
      mountReceiptDrivers(handle, USER_ID);
      await act(() => locks.idle());

      expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
      expect(selectFollowUps().map((item) => item.messageId)).toEqual([
        "queued-1",
        "queued-2",
      ]);
    });

    it("keeps a started opening and its queue without Web Locks", async () => {
      registerLostAnswerHandoff(true);
      attachTwoFollowUps();
      const queued = selectFollowUps();
      const handle = buildHandle(false, CHAT_ID);
      handles.push(handle);
      markSnapshotLoadedAndActable(handle, false);
      handle.store.setState({ messageDelivery: openingDelivery(2, STARTED) });
      await locks.idle();
      removeComposerWebLocks();
      try {
        mountReceiptDrivers(handle, USER_ID);
        expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
        expect(selectFollowUps()).toEqual(queued);
      } finally {
        locks = installComposerWebLocks();
      }
    });

    it.each([
      { phase: "started", delivered: 2 },
      { phase: "started", delivered: 1 },
      { phase: "withdrawn", delivered: 1 },
      { phase: "withdrawn", delivered: 2 },
    ])(
      "reconciles the surviving tab on $phase after a sibling removed $delivered delivered follow-ups",
      async ({ phase, delivered }) => {
        registerLostAnswerHandoff(true);
        attachTwoFollowUps();
        const store = useInitialChatHandoffStore.getState();
        const held = selectInitialChatHandoff(store, SCOPE);
        if (!held?.followUps) throw new Error("Missing queued opening");
        const key = recordMapStorageKey(
          persistKey(STORE_KEYS.initialChatHandoff),
          held.key,
        );
        const remaining = held.followUps.slice(delivered);
        store.markFollowUpsSettled(
          held,
          held.followUps.slice(0, delivered).map((item) => item.clientActionId),
        );
        expect(store.attachFollowUps(SCOPE, CHAT_ID, "msg-1", remaining)).toBe(
          true,
        );
        const saved = localStorage.getItem(key);
        if (!saved) throw new Error("Missing compacted queue");
        // The surviving tab still has the longer queue and no in-memory send history.
        useInitialChatHandoffStore.setState({
          handoffs: store.handoffs,
          settledFollowUpIds: store.settledFollowUpIds,
        });
        localStorage.setItem(key, saved);
        const handle = buildHandle(false, CHAT_ID);
        handles.push(handle);
        markSnapshotLoadedAndActable(handle, false);
        handle.store.setState({
          messageDelivery: openingDelivery(1, { phase: "pending" }),
        });
        mountReceiptDrivers(handle, USER_ID);
        const withdrawn = phase === "withdrawn";
        act(() =>
          handle.store.setState({
            messageDelivery: openingDelivery(
              2,
              withdrawn
                ? {
                    phase: "withdrawn",
                    code: "MESSAGE_START_INTERRUPTED",
                    reason: "Not started",
                    missingHashes: [],
                    restore: { content: textDoc("first message") },
                    restoreClaimed: false,
                  }
                : STARTED,
            ),
          }),
        );
        await act(() => locks.idle());
        expect(
          handle.store
            .getState()
            .pendingUserMessages.map((item) => item.messageId),
        ).toEqual(withdrawn ? [] : remaining.map((item) => item.messageId));
        if (withdrawn) {
          expect(draftText()).toContain("first message");
          expect(draftText()).not.toContain("first queued");
          expect(draftText().includes("second queued")).toBe(delivered === 1);
          expect(
            handle.store.getState().peekMessageDeliveryRestoration(),
          ).toBeNull();
        } else expect(draftText()).toBe("");
        expect(
          selectInitialChatHandoff(
            useInitialChatHandoffStore.getState(),
            SCOPE,
          ),
        ).toBeNull();
        expect(localStorage.getItem(key)).toBe("null");
      },
    );

    it("refuses a shortened queue without evidence that the missing follow-up was sent", async () => {
      registerLostAnswerHandoff(true);
      attachTwoFollowUps();
      const row = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        SCOPE,
      );
      if (!row?.followUps) throw new Error("Missing queued opening");
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.initialChatHandoff),
        row.key,
      );
      localStorage.setItem(
        key,
        JSON.stringify({ ...row, followUps: row.followUps.slice(1) }),
      );
      const handle = buildHandle(false, CHAT_ID);
      handles.push(handle);
      markSnapshotLoadedAndActable(handle, false);
      handle.store.setState({ messageDelivery: openingDelivery(2, STARTED) });
      mountReceiptDrivers(handle, USER_ID);
      await act(() => locks.idle());
      expect(handle.store.getState().pendingUserMessages).toHaveLength(0);
      expect(selectFollowUps()).toEqual(row.followUps);
    });

    it.for(["reconnect", "Stop"] as const)(
      "keeps only the unsent image after a refused queue compaction and %s",
      async (outcome, { onTestFinished }) => {
        registerLostAnswerHandoff(true);
        const first = textDoc("plain queued");
        expect(await queueFromComposer(first)).toBe(true);
        const hash = await putAndEnd(startImageWrite(), pngBytes());
        expect(await queueFromComposer(byHashImageDoc(hash))).toBe(true);
        const queued = selectFollowUps();
        const key = recordMapStorageKey(
          persistKey(STORE_KEYS.initialChatHandoff),
          Object.keys(useInitialChatHandoffStore.getState().handoffs)[0],
        );
        const refused = Promise.withResolvers<void>();
        const write = localStorage.setItem.bind(localStorage);
        const writeSession = sessionStorage.setItem.bind(sessionStorage);
        const spy = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(function (this: Storage, target, value) {
            if (
              this === localStorage &&
              target === key &&
              value.includes(`"followUps":${JSON.stringify(queued.slice(1))}`)
            ) {
              spy.mockRestore();
              refused.resolve();
              throw new DOMException("quota", "QuotaExceededError");
            }
            (this === sessionStorage ? writeSession : write)(target, value);
          });
        onTestFinished(() => spy.mockRestore());
        const handle = buildHandle(false, CHAT_ID);
        handles.push(handle);
        markSnapshotLoadedAndActable(handle, false);
        handle.store.setState({
          messageDelivery: openingDelivery(
            1,
            outcome === "Stop" ? { phase: "preparing" } : STARTED,
          ),
        });
        const sent = Promise.withResolvers<void>();
        onTestFinished(
          handle.store.subscribe(({ pendingUserMessages }) => {
            if (pendingUserMessages.length >= 2) sent.resolve();
          }),
        );
        mountReceiptDrivers(handle, USER_ID);
        await refused.promise;
        if (outcome === "Stop") {
          const stop = stopOpening({
            ...OPENING_CHAT,
            messageId: "msg-1",
            clientActionId: "cai-1",
          });
          onTestFinished(() => stop.finish(false));
          act(() =>
            useComposerDraftStore
              .getState()
              .replaceDraft(ADDRESS, textDoc("newer typing"), null),
          );
          await act(() => locks.idle());
          expect(
            handle.store
              .getState()
              .pendingUserMessages.map((row) => row.messageId),
          ).toEqual([queued[0].messageId]);
          const withdrawn = openingDelivery(2, {
            phase: "withdrawn",
            code: "MESSAGE_START_INTERRUPTED",
            reason: "Stopped",
            missingHashes: [],
            restore: { content: textDoc("first message") },
            restoreClaimed: false,
          });
          act(() => {
            handle.store.setState({ messageDelivery: withdrawn });
            stop.finish(false);
          });
          await act(() => locks.idle());
          const restored = draftText();
          expect(restored).toContain("first message");
          expect(restored).not.toContain("plain queued");
          expect(restored).toContain("newer typing");
          expect(restored.match(/hello/g)).toHaveLength(1);
          act(() =>
            handle.store.setState({ messageDelivery: { ...withdrawn } }),
          );
          await act(() => locks.idle());
          expect(draftText()).toEqual(restored);
          return;
        }
        act(() => handle.store.setState({ accessVerdictEpoch: null }));
        act(() =>
          handle.store.setState({
            accessVerdictEpoch: handle.store.getState().connectionEpoch,
          }),
        );
        await sent.promise;
        await locks.idle();
        const messages = handle.store.getState().pendingUserMessages;
        expect(
          messages.map(({ clientActionId, messageId }) => [
            clientActionId,
            messageId,
          ]),
        ).toEqual(
          queued.map(({ clientActionId, messageId }) => [
            clientActionId,
            messageId,
          ]),
        );
        expect(messages[0].content).toEqual(first);
        expect(
          extractPlainTextFromComposerJSONContent(messages[1].content),
        ).toContain("hello");
        expect(findImageAttrs(messages[1].content)?.b64content).toEqual(
          expect.any(String),
        );
      },
    );

    it("releases the ordered follow-ups once, with their original IDs and rich content, only on a fresh verdict, as the owner, once started", async ({
      onTestFinished,
    }) => {
      registerLostAnswerHandoff(true);
      expect(await queueFromComposer(textDoc("plain queued"))).toBe(true);
      const hash = await putAndEnd(startImageWrite(), pngBytes());
      expect(await queueFromComposer(byHashImageDoc(hash))).toBe(true);
      const stale = useInitialChatHandoffStore.getState().handoffs;
      expect(await queueFromComposer(MENTION_FOLLOW_UP)).toBe(true);
      const queued = selectFollowUps();
      // A sibling appended the last follow-up after this tab's last read.
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.initialChatHandoff),
        Object.keys(stale)[0],
      );
      const saved = localStorage.getItem(key);
      if (!saved) throw new Error("expected the sibling queue");
      useInitialChatHandoffStore.setState({ handoffs: stale });
      localStorage.setItem(key, saved);
      const handle = buildHandle(false, CHAT_ID);
      handles.push(handle);
      markSnapshotLoadedAndActable(handle, false);
      handle.store.setState({
        messageDelivery: openingDelivery(1, { phase: "pending" }),
        accessVerdictEpoch: null,
      });
      const mounted = mountReceiptDrivers(handle, "user-2");

      act(() => {
        handle.store.setState({ messageDelivery: openingDelivery(2, STARTED) });
      });
      expect(
        connectionChatAccessVerdict(handle.store.getState()).kind,
      ).not.toBe("allowed");
      expect(handle.store.getState().pendingUserMessages).toHaveLength(0);

      act(() => {
        handle.store.setState({
          accessVerdictEpoch: handle.store.getState().connectionEpoch,
        });
      });
      expect(handle.store.getState().pendingUserMessages).toHaveLength(0);

      // Subscribed before the rerender, so the store's own notification
      // cannot be missed.
      const released = Promise.withResolvers<void>();
      onTestFinished(
        handle.store.subscribe(({ pendingUserMessages }) => {
          if (pendingUserMessages.length >= queued.length) released.resolve();
        }),
      );
      mounted.rerender({ profileUserId: USER_ID });
      await released.promise;
      expect(
        handle.store
          .getState()
          .pendingUserMessages.map((message) => [
            message.messageId,
            message.clientActionId,
          ]),
      ).toEqual(queued.map((item) => [item.messageId, item.clientActionId]));
      const [, image, rich] = handle.store.getState().pendingUserMessages;
      expect(findImageAttrs(image.content)?.b64content).toEqual(
        expect.any(String),
      );
      expect(rich.content).toEqual(MENTION_FOLLOW_UP);

      mounted.rerender({ profileUserId: USER_ID });
      expect(handle.store.getState().pendingUserMessages).toHaveLength(3);
    });

    it.each(["started", "withdrawn"] as const)(
      "sends the follow-ups once while preparing and keeps the opening until it is %s",
      async (outcome) => {
        registerLostAnswerHandoff(true);
        expect(await queueFromComposer(textDoc("first queued"))).toBe(true);
        const [sent] = selectFollowUps();
        const handle = buildHandle(false, CHAT_ID);
        handles.push(handle);
        markSnapshotLoadedAndActable(handle, false);
        handle.store.setState({
          messageDelivery: openingDelivery(1, { phase: "preparing" }),
        });
        mountReceiptDrivers(handle, USER_ID);
        await act(() => locks.idle());
        const sentIds = () =>
          handle.store
            .getState()
            .pendingUserMessages.map((message) => message.messageId);
        expect(sentIds()).toEqual([sent.messageId]);
        expect(selectFollowUps()).toEqual([]);

        // Typed while the worktree is still being created.
        await act(async () => {
          expect(await queueFromComposer(textDoc("second queued"))).toBe(true);
        });
        await act(() => locks.idle());
        expect(sentIds()).toHaveLength(2);

        act(() =>
          handle.store.setState({
            messageDelivery: openingDelivery(
              2,
              outcome === "started"
                ? STARTED
                : {
                    phase: "withdrawn",
                    code: "MESSAGE_START_INTERRUPTED",
                    reason: "Not started",
                    missingHashes: [],
                    restore: { content: textDoc("first message") },
                    restoreClaimed: false,
                  },
            ),
          }),
        );
        await act(() => locks.idle());
        expect(sentIds()).toHaveLength(2);
        expect(draftText()).toBe(outcome === "started" ? "" : "first message");
        expect(
          selectInitialChatHandoff(
            useInitialChatHandoffStore.getState(),
            SCOPE,
          ),
        ).toBeNull();
      },
    );

    it("restores the opening, the ordered rich queue and newer typing to the draft in one write, sends nothing, and a restart writes nothing again", async () => {
      registerLostAnswerHandoff(true);
      const emptyTab = useInitialChatHandoffStore.getState().handoffs;
      const key = recordMapStorageKey(
        persistKey(STORE_KEYS.initialChatHandoff),
        Object.keys(emptyTab)[0],
      );
      expect(await queueFromComposer(textDoc("plain queued"))).toBe(true);
      expect(await queueFromComposer(MENTION_FOLLOW_UP)).toBe(true);
      const hash = await putAndEnd(startImageWrite(), pngBytes());
      expect(await queueFromComposer(byHashImageDoc(hash))).toBe(true);
      useComposerDraftStore
        .getState()
        .replaceDraft(ADDRESS, textDoc("newer typing"), null);
      const withdrawn = openingDelivery(2, {
        phase: "withdrawn",
        code: "MESSAGE_START_INTERRUPTED",
        reason: "Not started",
        missingHashes: [],
        restore: { content: textDoc("first message") },
        restoreClaimed: false,
      });
      const first = buildHandle(false, CHAT_ID);
      handles.push(first);
      markSnapshotLoadedAndActable(first, false);
      first.store.setState({
        messageDelivery: openingDelivery(1, { phase: "pending" }),
      });
      await locks.idle();
      // A sibling queued all three messages after this tab opened.
      const saved = localStorage.getItem(key);
      if (saved === null) throw new Error("expected the saved handoff");
      useInitialChatHandoffStore.setState({ handoffs: emptyTab });
      localStorage.setItem(key, saved);
      const mounted = mountReceiptDrivers(first, USER_ID);
      const write = localStorage.setItem.bind(localStorage);
      const journalKey = phoneDraftRowKey(
        COMPOSER_DRAFTS_KEY,
        USER_ID,
        "pending",
        "active",
      );
      const refusal = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (name === journalKey)
            throw new DOMException("quota", "QuotaExceededError");
          write(name, value);
        });
      try {
        act(() => {
          first.store.setState({ messageDelivery: withdrawn });
        });
        await act(() => locks.idle());
        expect(draftText()).toBe("newer typing");
        expect(
          first.store.getState().peekMessageDeliveryRestoration(),
        ).not.toBeNull();
        expect(selectFollowUps()).toHaveLength(3);
      } finally {
        refusal.mockRestore();
      }
      const restored = [
        ...(textDoc("first message").content ?? []),
        ...(textDoc("plain queued").content ?? []),
        ...(MENTION_FOLLOW_UP.content ?? []),
        ...(byHashImageDoc(hash).content ?? []),
        ...(textDoc("newer typing").content ?? []),
      ];
      const draftBlocks = () =>
        useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content
          .content;
      mounted.unmount();
      expect(await queueFromComposer(textDoc("later"))).toBe(false);
      const tombstone = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (name === key && value === "null")
            throw new DOMException("quota", "QuotaExceededError");
          write(name, value);
        });
      try {
        const remounted = mountReceiptDrivers(first, USER_ID);
        await act(() => locks.idle());
        expect(draftBlocks()).toEqual(restored);
        expect(
          first.store.getState().peekMessageDeliveryRestoration(),
        ).not.toBeNull();
        expect(selectFollowUps()).toHaveLength(3);
        remounted.unmount();
      } finally {
        tombstone.mockRestore();
      }

      // The person clears the saved draft before the host hears about it.
      useComposerDraftStore.getState().clearDraft(ADDRESS);
      await locks.idle();
      mountReceiptDrivers(first, USER_ID);
      await act(() => locks.idle());
      expect(draftText()).toBe("");
      expect(
        first.store.getState().peekMessageDeliveryRestoration(),
      ).toBeNull();
      expect(first.store.getState().pendingUserMessages).toHaveLength(0);
      expect(localStorage.getItem(key)).toBe("null");

      // A reload re-states the same unclaimed withdrawal to a fresh store.
      cleanup();
      first.dispose();
      handles = [];
      writePersistedDeliveryRestoreAck(ACK_SCOPE, null);
      await useComposerDraftStore.persist.rehydrate();
      await useInitialChatHandoffStore.persist.rehydrate();
      const second = buildHandle(false, CHAT_ID);
      handles.push(second);
      markSnapshotLoadedAndActable(second, false);
      second.store.setState({ messageDelivery: withdrawn });
      mountReceiptDrivers(second, USER_ID);
      await act(() => locks.idle());

      expect(draftText()).toBe("");
      expect(second.store.getState().pendingUserMessages).toHaveLength(0);
    });
  });
});

describe("initial-chat-handoff driver: the files of a message it sends itself", () => {
  afterEach(() => {
    resetHostConnectionRegistryForTest();
  });

  function teamOwnsTheComputer(): void {
    installHostDirectoryRows([
      sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" }),
    ]);
  }

  function textWithFile(text: string, file: DeviceFile): JsonContent {
    return {
      type: "doc",
      content: [
        ...(textDoc(text).content ?? []),
        ...(docOfDeviceFiles([file]).content ?? []),
      ],
    };
  }

  function mountSending(
    handle: ChatSessionStoreHandle,
    nodeId: string,
    supplyFiles: ChatFilesSupply,
  ) {
    const getDraftBlobBridgeSupported = (): boolean => false;
    const draftTarget = plainRestoreTarget(handle.epicId, nodeId);
    return renderHook(() => {
      const paused = useInitialChatHandoffDriver({
        handle,
        nodeId,
        draftTarget,
        scope: SCOPE,
        profileUserId: USER_ID,
        supplyFiles,
        getDraftBlobBridgeSupported,
        isQueueEditOpen: () => false,
      });
      useChatMessageDeliveryRestoreDriver({
        waitingForFollowUps: paused,
        handle,
        draftTarget,
        profileUserId: USER_ID,
      });
    });
  }

  function actableHandle(): ChatSessionStoreHandle {
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    return handle;
  }

  it("sends the opening once, under its own ids, after the computer has its file", async () => {
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [file],
    });
    registerWaitingChatHandoff(textWithFile("first message", file));
    const handle = actableHandle();

    mountSending(handle, CHAT_ID, computer.supply);
    const content = await dispatchedResendContent(handle);

    expect(computer.put).toHaveBeenCalledTimes(1);
    expect(messageFiles(content).map(({ hash }) => hash)).toEqual([file.hash]);
    expect(
      handle.store
        .getState()
        .pendingUserMessages.map((message) => message.messageId),
    ).toEqual(["msg-1"]);
  });

  it.each([
    { label: "has no snapshot", state: { snapshotLoaded: false } },
    {
      label: "has not said who may write",
      state: { accessVerdict: { kind: "pending" as const } },
    },
  ])(
    "asks nothing while the chat $label, and asks once it can take the message",
    async ({ state }) => {
      const file = await deviceFile("a.csv");
      const computer = fileComputer({
        hostId: HOST_ID,
        files: [file],
        held: [file],
      });
      const supply = vi.fn(computer.supply);
      registerWaitingChatHandoff(textWithFile("first message", file));
      const handle = actableHandle();
      handle.store.setState(state);

      mountSending(handle, CHAT_ID, supply);
      expect(supply).not.toHaveBeenCalled();

      act(() => markSnapshotLoadedAndActable(handle, false));
      await dispatchedResendContent(handle);
      expect(supply).toHaveBeenCalledTimes(1);
    },
  );

  const firstMessage = {
    ...ADDRESS,
    hostId: HOST_ID,
    snapshotHostId: HOST_ID,
    userId: USER_ID,
    messageId: "msg-1",
    clientActionId: "cai-1",
  };

  function openChat() {
    const chat = createLegacyChatSessionHarness(firstMessage);
    handles.push(chat.handle);
    emitLegacySnapshot(chat.callbacks(), firstMessage, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    return chat;
  }

  it.each([false, true])(
    "returns a cancelled append once after hydration, before later typing (saved queue %s)",
    async (queued) => {
      const { queuedPrompt } =
        await import("@/stores/chats/__tests__/reaction-store-harness");
      const draftId = "appended-thread";
      const target = { ...firstMessage, sentDraftId: draftId };
      const content = textDoc("appended message");
      showSentDraft({
        ...firstMessage,
        draftId,
        content,
        settings: SETTINGS,
        worktreeIntent: null,
      });
      markSentDraftDelivered(draftId);
      const preview = useInitialChatHandoffStore
        .getState()
        .sentDrafts.get(draftId);
      if (!preview) throw new Error("Missing preview");
      const row = sentDraftScope(preview);
      if (!row) throw new Error("Missing draft scope");
      if (queued)
        expect(
          saveSentDraftQueue({
            ...row,
            chatId: "proposed",
            followUps: [
              {
                text: "queued after",
                messageId: "next",
                clientActionId: "send-next",
              },
            ],
          }),
        ).toBe(true);
      useComposerDraftStore
        .getState()
        .replaceDraft(ADDRESS, textDoc("later typing"), null);
      const chat = openChat();
      const stop = stopOpening(target);
      stop.follow(chat.handle.store.getState(), true);
      const callbacks = chat.callbacks();
      callbacks.onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        queue: {
          status: "paused",
          items: [
            queuedPrompt({
              messageId: target.messageId,
              content,
              userId: USER_ID,
              status: "pending",
            }),
          ],
        },
      });
      const cancel = chat.sent.at(0);
      if (cancel?.kind !== "queueCancel")
        throw new Error("Expected a queue cancellation");
      callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        clientActionId: cancel.clientActionId,
        action: "queueCancel",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
      await useInitialChatHandoffStore.persist.rehydrate();
      const mount = () => mountSending(chat.handle, CHAT_ID, vi.fn());
      const view = mount();
      await act(() => locks.idle());
      expect(draftText()).toMatch(
        queued
          ? /appended message.*queued after.*later typing/s
          : /appended message.*later typing/s,
      );
      const returned = draftText();
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), target),
      ).toBeNull();
      view.unmount();
      mount();
      await act(() => locks.idle());
      expect(draftText()).toEqual(returned);
      expect(chat.sent).toEqual([cancel]);
    },
  );

  async function interruptUpload(withQueue: boolean) {
    const file = await deviceFile("opening.csv");
    const content = textWithFile("first message", file);
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [file],
    });
    const uploading = Promise.withResolvers<void>();
    const upload = Promise.withResolvers<{ readonly ok: true }>();
    computer.put.mockImplementationOnce(() => {
      uploading.resolve();
      return upload.promise;
    });
    const supplied = Promise.withResolvers<void>();
    const supply: ChatFilesSupply = (prompt, press, hostOwner) =>
      computer.supply(prompt, press, hostOwner).finally(supplied.resolve);
    registerWaitingHandoff(content, true);
    if (withQueue) {
      attachTwoFollowUps();
      const store = useInitialChatHandoffStore.getState();
      const row = selectInitialChatHandoff(store, SCOPE);
      if (!row) throw new Error("Missing opening");
      store.markFollowUpsSettled(row, ["queued-action-1"]);
      useComposerDraftStore
        .getState()
        .replaceDraft(ADDRESS, textDoc("new typing"), null);
    }
    const chat = openChat();
    const mount = () => mountSending(chat.handle, CHAT_ID, supply);
    const view = mount();
    await uploading.promise;
    act(() => {
      chat.handle.store.getState().adoptOpeningStop(stopOpening(firstMessage));
    });
    const finish = async (success: boolean) => {
      await act(async () => {
        if (success) upload.resolve({ ok: true });
        else upload.reject(new Error("Upload refused"));
        await supplied.promise;
      });
      expect(chat.handle.store.getState().pendingUserMessages).toHaveLength(0);
      expect(chat.handle.store.getState().failedSendRestoration).toBeNull();
    };
    return { chat, content, finish, view, mount, file };
  }

  it.each(["late success", "late refusal", "late turn"] as const)(
    "returns the unsent opening with files once on Stop during upload (%s)",
    async (scenario) => {
      const { chat, content, finish, mount, view } =
        await interruptUpload(false);
      const draft = () =>
        useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content;
      expect(draft()).toEqual(content);
      expect(chat.handle.store.getState().heldStop).toBeNull();
      await finish(scenario !== "late refusal");
      view.unmount();
      expect(chat.sent).toEqual([]);
      if (scenario === "late turn") {
        chat.handle.dispose();
        useAuthStore.setState({
          profile: {
            userId: USER_ID,
            userName: "Owner",
            email: "owner@example.com",
          },
        });
        const sessions = getChatSessionRegistry();
        const watch = render(<OpeningIntentStreams navigate={vi.fn()} />);
        const replacement = openChat();
        onTestFinished(() => sessions.forceRelease(EPIC_ID, CHAT_ID, HOST_ID));
        act(() => {
          sessions.acquire(
            { ...firstMessage, scopeKey: "replacement" },
            () => ({ ...replacement.handle, servingHostId: HOST_ID }),
          );
        });
        mountSending(replacement.handle, CHAT_ID, supplyWithNoComputer);
        const withdrawal = {
          ...ADDRESS,
          kind: "messageDeliveryChanged" as const,
          hasBinaryPayload: false as const,
          delivery: openingDelivery(2, {
            phase: "withdrawn",
            code: "MESSAGE_START_INTERRUPTED",
            reason: "Stopped",
            missingHashes: [],
            restore: { content },
            restoreClaimed: false,
          }),
        };
        act(() => {
          emitOpeningTurn(
            replacement.callbacks(),
            firstMessage,
            "msg-1",
            "late",
          );
          expect(replacement.sent).toMatchObject([
            { kind: "stop", turnId: "late" },
          ]);
          replacement.callbacks().onMessageDeliveryChanged(withdrawal);
        });
        await act(() => locks.idle());
        expect(replacement.sent).toMatchObject([
          { kind: "stop", turnId: "late" },
          { kind: "messageDeliveryRestored", messageId: "msg-1" },
        ]);
        watch.unmount();
        sessions.forceRelease(EPIC_ID, CHAT_ID, HOST_ID);
        const reopened = openChat();
        act(() => reopened.callbacks().onMessageDeliveryChanged(withdrawal));
        expect(
          reopened.handle.store.getState().peekMessageDeliveryRestoration(),
        ).toBeNull();
        expect(reopened.sent).toMatchObject([
          { kind: "messageDeliveryRestored", messageId: "msg-1" },
        ]);
      } else mount();
      expect(draft()).toEqual(content);
    },
  );

  it("keeps a refused retry in the chat and the stopped upload only in the box after recovery", async () => {
    const { chat, content, finish, view } = await interruptUpload(false);
    await finish(true);
    const other = textDoc("another message");
    const messageId = "retry-in-the-same-chat";
    onTestFinished(() => {
      useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    });
    expect(
      keepUnsentMessage({
        ...ADDRESS,
        userId: USER_ID,
        hostId: HOST_ID,
        messageId,
        content: other,
        restoreContent: other,
        browserAnnotations: [],
        sender: { type: "user", userId: USER_ID },
        settings: SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        deliveryPolicy: "auto",
        worktreeIntent: null,
        sentAt: 1,
        reason: "original refusal",
      }),
    ).toBe(true);
    await act(async () => {
      await chat.handle.store.getState().recoverUnsentMessage(messageId, {
        kind: "retry",
        prepare: (dispatch, message) => {
          const prompt = sendableContent(message.content, NO_FILES);
          return (
            prompt !== null && dispatch(prompt, message.settings, undefined)
          );
        },
      });
    });
    const retry = chat.sent.find((frame) => frame.kind === "send");
    if (!retry) throw new Error("Expected the other message to retry");
    expect(retry.messageId).toBe(messageId);
    const storage = useUnsentMessageStore.persist.getOptions().storage;
    if (!storage) throw new Error("Missing unsent message storage");
    const write = vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
      throw new Error("Cannot replace the saved retry");
    });
    onTestFinished(() => write.mockRestore());
    act(() =>
      chat.callbacks().onActionAck({
        ...ADDRESS,
        kind: "actionAck",
        hasBinaryPayload: false,
        clientActionId: retry.clientActionId,
        action: "send",
        status: "rejected",
        reason: "second refusal",
        code: "not-owner",
        backgroundStopTaskIds: [],
        token: null,
      }),
    );
    expect(write).toHaveBeenCalled();
    view.unmount();
    chat.handle.dispose();
    await locks.idle();
    await useUnsentMessageStore.persist.rehydrate();
    await useInitialChatHandoffStore.persist.rehydrate();
    await useComposerDraftStore.persist.rehydrate();
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE),
    ).toBeNull();
    const reopened = openChat();
    mountSending(reopened.handle, CHAT_ID, supplyWithNoComputer);
    const rows = renderHook(() =>
      useUnsentMessages({
        ...ADDRESS,
        state: useStore(reopened.handle.store),
        userId: USER_ID,
      }),
    );
    expect(rows.result.current).toMatchObject([
      { messageId, content: other, reason: "original refusal" },
    ]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content,
    ).toEqual(content);
  });

  it("holds the interrupted upload and unsent suffix through refused draft writes and remount", async () => {
    desktopRelease.refuseRestore = true;
    const { chat, finish, mount, view, file } = await interruptUpload(true);
    await finish(false);
    expect(chat.sent).toEqual([]);
    expect(draftText()).toBe("new typing");
    expect(selectFollowUps()).toHaveLength(2);
    view.unmount();
    desktopRelease.refuseRestore = false;
    mount();
    expect(draftText()).toMatch(/first message.*second queued.*new typing/s);
    expect(draftText()).not.toContain("first queued");
    const restored =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content;
    if (!restored) throw new Error("Missing restored draft");
    expect(messageFiles(restored).map((item) => item.hash)).toEqual([
      file.hash,
    ]);
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE),
    ).toBeNull();
    expect(chat.sent).toEqual([]);
  });

  it("leaves a blocked return to the host if delivery appears before restoration", async () => {
    desktopRelease.refuseRestore = true;
    const { chat, view, mount, finish } = await interruptUpload(false);
    view.unmount();
    chat.handle.store.setState({
      messageDelivery: openingDelivery(1, STARTED),
    });
    desktopRelease.refuseRestore = false;
    mount();
    await finish(true);
    expect(draftText()).toBe("");
    expect(chat.sent).toEqual([]);
  });

  it.each(["direct", "setup failed first"] as const)(
    "finishes the held opening Stop when the host rejects its seeded send (%s)",
    (order) => {
      registerWaitingHandoff(textDoc("first message"), true);
      const chat = openChat();
      mountSending(chat.handle, CHAT_ID, supplyWithNoComputer);
      expect(chat.sent).toMatchObject([
        { kind: "send", clientActionId: "cai-1" },
      ]);
      const callbacks = chat.callbacks();
      act(() => {
        callbacks.onTurnStateChanged({
          ...ADDRESS,
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          runStatus: "running",
          activeTurn: null,
        });
        chat.handle.store
          .getState()
          .adoptOpeningStop(stopOpening(firstMessage));
      });
      expect(chat.handle.store.getState().heldStop?.messageId).toBe("msg-1");
      if (order === "setup failed first") {
        act(() => {
          expect(
            chat.handle.store.getState().takeSetupFailedRestoration("msg-1"),
          ).toEqual(textDoc("first message"));
        });
      }
      act(() =>
        callbacks.onActionAck({
          ...ADDRESS,
          kind: "actionAck",
          hasBinaryPayload: false,
          clientActionId: "cai-1",
          action: "send",
          status: "rejected",
          reason: "refused",
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      expect(chat.handle.store.getState().heldStop).toBeNull();
      expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
        0,
      );
      expect(chat.sent).toHaveLength(1);
    },
  );

  it("never infers an upload return from an idle snapshot alone", () => {
    registerWaitingHandoff(textDoc("first message"), true);
    const chat = openChat();
    chat.handle.store.getState().adoptOpeningStop(stopOpening(firstMessage));
    mountSending(chat.handle, CHAT_ID, supplyWithNoComputer);
    expect(draftText()).toBe("");
    expect(chat.sent).toEqual([]);
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  });

  it("sends the opening once when the same person signs in again during its upload", async () => {
    const signIn = await createRealSignInBinding();
    hostSpine.auth = signIn.auth;
    onTestFinished(() => {
      hostSpine.auth = null;
      signIn.dispose();
    });
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [file],
    });
    const uploading = Promise.withResolvers<void>();
    const firstUpload = Promise.withResolvers<{ readonly ok: true }>();
    computer.put.mockImplementationOnce(() => {
      uploading.resolve();
      return firstUpload.promise;
    });
    registerWaitingChatHandoff(textWithFile("first message", file));
    const handle = actableHandle();

    mountSending(handle, CHAT_ID, computer.supply);
    await uploading.promise;
    await act(() => signIn.reenter());
    firstUpload.resolve({ ok: true });

    const content = await dispatchedResendContent(handle);
    expect(messageFiles(content).map(({ hash }) => hash)).toEqual([file.hash]);
    expect(
      handle.store
        .getState()
        .pendingUserMessages.map((message) => message.messageId),
    ).toEqual(["msg-1"]);
  });

  it("sends the opening once when another tab clears the drafts during its upload", async () => {
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [file],
    });
    const uploading = Promise.withResolvers<void>();
    const firstUpload = Promise.withResolvers<{ readonly ok: true }>();
    computer.put.mockImplementationOnce(() => {
      uploading.resolve();
      return firstUpload.promise;
    });
    registerWaitingChatHandoff(textWithFile("first message", file));
    const handle = actableHandle();

    mountSending(handle, CHAT_ID, computer.supply);
    await uploading.promise;
    const before = draftMirrorWriteSignal();
    act(() => {
      window.localStorage.setItem(phoneDraftLifetimeKey, "cleared");
      window.dispatchEvent(
        new StorageEvent("storage", { key: phoneDraftLifetimeKey }),
      );
    });
    // The next draft write of this window ends those from before the Clear.
    draftMirrorWriteSignal();
    expect(before.aborted).toBe(true);
    firstUpload.resolve({ ok: true });

    await dispatchedResendContent(handle);
    expect(
      handle.store
        .getState()
        .pendingUserMessages.map((message) => message.messageId),
    ).toEqual(["msg-1"]);
  });

  it("asks nothing for the files of another chat's opening", async () => {
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [file],
    });
    const elsewhere = vi.fn(computer.supply);
    registerWaitingChatHandoff(textWithFile("first message", file));
    const other = buildHandle(false, "chat-other");
    handles.push(other);
    markSnapshotLoadedAndActable(other, false);
    const handle = actableHandle();

    mountSending(other, "chat-other", elsewhere);
    mountSending(handle, CHAT_ID, computer.supply);
    await dispatchedResendContent(handle);

    expect(elsewhere).not.toHaveBeenCalled();
  });

  it("puts a stopped opening and what was queued behind it back in the composer, in order", async () => {
    teamOwnsTheComputer();
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [],
    });
    registerWaitingChatHandoff(textWithFile("first message", file));
    attachTwoFollowUps();
    const handle = actableHandle();
    const returned = vi.fn(handle.store.getState().returnSeededUserMessage);
    handle.store.setState({ returnSeededUserMessage: returned });

    mountSending(handle, CHAT_ID, computer.supply);
    await waitFor(() => expect(selectFollowUps()).toEqual([]));

    expect(returned).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "msg-1",
        reason: "a.csv isn't available. Attach what's missing again.",
      }),
    );
    expect(handle.store.getState().pendingUserMessages).toEqual([]);
    expect(draftText()).toMatch(/first message.*first queued.*second queued/s);
  });

  it("sends what goes ahead of a stopped follow-up, and returns it and those after it in order", async () => {
    teamOwnsTheComputer();
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [],
    });
    registerLostAnswerHandoff(true);
    expect(await queueFromComposer(textDoc("plain queued"))).toBe(true);
    expect(await queueFromComposer(textWithFile("with a file", file))).toBe(
      true,
    );
    expect(await queueFromComposer(textDoc("queued last"))).toBe(true);
    const ahead = selectFollowUps()[0].messageId;
    const handle = actableHandle();
    handle.store.setState({ messageDelivery: openingDelivery(2, STARTED) });

    mountSending(handle, CHAT_ID, computer.supply);
    await waitFor(() => expect(draftText()).toContain("queued last"));

    expect(
      handle.store
        .getState()
        .pendingUserMessages.map((message) => message.messageId),
    ).toEqual([ahead]);
    expect(draftText()).toMatch(/with a file.*queued last/s);
    expect(draftText()).not.toContain("plain queued");
  });

  it("supplies and sends the first follow-up's file under its own action id once its own message is out", async () => {
    const file = await deviceFile("a.csv");
    const computer = fileComputer({
      hostId: HOST_ID,
      files: [file],
      held: [file],
    });
    const supply = vi.fn(computer.supply);
    registerWaitingChatHandoff(textDoc("first message"));
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        {
          text: "follow-up with file",
          content: textWithFile("follow-up with file", file),
          messageId: "follow-up-1",
          clientActionId: "follow-up-action-1",
        },
      ]);
    const handle = actableHandle();

    mountSending(handle, CHAT_ID, supply);
    await dispatchedResendContent(handle);
    await waitFor(() => expect(computer.put).toHaveBeenCalledTimes(1));

    act(() => {
      handle.store.setState({
        acceptedActions: {
          "cai-1": {
            clientActionId: "cai-1",
            action: "send",
            queueItemId: null,
            checkpointId: null,
            revertArtifacts: null,
            interviewBlockId: null,
            interviewDeliveryRetry: null,
            messageId: "msg-1",
            acceptedAt: 1,
            restore: null,
            sender: null,
            settings: null,
            accountContext: null,
            deliveryPolicy: null,
            restoreWorktreeIntent: null,
            displayWorktreeIntent: null,
            connectionEpoch: 0,
            confirmedByHost: false,
          },
        },
      });
    });

    await waitFor(() =>
      expect(handle.store.getState().pendingUserMessages).toHaveLength(2),
    );
    expect(supply).toHaveBeenCalledTimes(1);
    expect(
      handle.store
        .getState()
        .pendingUserMessages.map((message) => [
          message.messageId,
          message.clientActionId,
        ]),
    ).toEqual([
      ["msg-1", "cai-1"],
      ["follow-up-1", "follow-up-action-1"],
    ]);
    const followUp = handle.store.getState().pendingUserMessages.at(1);
    if (followUp === undefined) throw new Error("expected the sent follow-up");
    expect(messageFiles(followUp.content).map(({ hash }) => hash)).toEqual([
      file.hash,
    ]);
  });
});

describe("initial-chat-handoff driver: its computer changes owner while a message waits", () => {
  const LINE = "This computer has a new owner, so your message wasn't sent.";
  const PERSONAL = {
    ...sandboxHostEntry(HOST_ID, null),
    sandbox: null,
    owner: { kind: "user" as const, id: USER_ID },
  };
  const TEAM = {
    ...PERSONAL,
    owner: { kind: "team" as const, id: "team-1", name: "Team" },
  };
  const UNREADABLE = { ...PERSONAL, owner: null };
  const TYPED_BEFORE = { kind: "user" as const, id: USER_ID };
  const TYPED_AFTER = { kind: "team" as const, id: "team-1" };
  const STANDARD: ChatRunSettings = { ...SETTINGS, permissionMode: "auto" };

  beforeEach(() => {
    installHostDirectoryRows([PERSONAL]);
    useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    vi.mocked(toast.warning).mockClear();
  });
  afterEach(() => {
    useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    resetHostConnectionRegistryForTest();
  });

  function actable(): ChatSessionStoreHandle {
    const handle = buildHandle(false, CHAT_ID);
    handles.push(handle);
    markSnapshotLoadedAndActable(handle, false);
    return handle;
  }

  const sentIds = (handle: ChatSessionStoreHandle) =>
    handle.store
      .getState()
      .pendingUserMessages.map((message) => message.messageId);
  const notSent = () =>
    Object.values(useUnsentMessageStore.getState().messages).map(
      ({ messageId, settings, reason }) => ({ messageId, settings, reason }),
    );
  const quiet = () => act(() => locks.idle());

  const refuseUnsentWrites = () => refuseWrites([STORE_KEYS.unsentMessages]);

  function refuseWrites(stores: readonly string[]) {
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    const refused: string[] = [];
    const save = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (stores.some((store) => key.startsWith(persistKey(store)))) {
          refused.push(key);
          throw new DOMException("full", "QuotaExceededError");
        }
        (this === localStorage ? local : session)(key, value);
      });
    const restore = () => save.mockRestore();
    onTestFinished(restore);
    return { refused, restore };
  }

  describe("the opening", () => {
    const OPENING = { messageId: "msg-1", settings: SETTINGS, reason: LINE };
    const handoff = () =>
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE);

    function takenForSend(followUps: readonly TaskFollowUp[]): void {
      registerWaitingChatHandoff(textDoc("for my own computer"));
      useInitialChatHandoffStore
        .getState()
        .attachFollowUps(SCOPE, CHAT_ID, "msg-1", followUps);
    }
    const followUp = (
      id: string,
      hostOwner: TaskFollowUp["hostOwner"],
      settings: ChatRunSettings,
    ): TaskFollowUp => ({
      text: `words of ${id}`,
      messageId: id,
      clientActionId: `send-${id}`,
      hostOwner,
      settings,
    });

    const OPENING_ROW: UnsentMessage = {
      messageId: "msg-1",
      userId: USER_ID,
      hostId: HOST_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      content: textDoc("for my own computer"),
      restoreContent: textDoc("for my own computer"),
      browserAnnotations: [],
      sender: { type: "user", userId: USER_ID },
      settings: SETTINGS,
      accountContext: { type: "PERSONAL" },
      sentFromHostId: null,
      deliveryPolicy: "auto",
      worktreeIntent: null,
      sentAt: 1,
      reason: LINE,
    };

    it.each([
      { when: "its box is free", typed: "", restart: false, editing: false },
      {
        when: "its box holds newer text",
        typed: "typed since",
        restart: false,
        editing: false,
      },
      {
        when: "a queue edit has its box",
        typed: "",
        restart: false,
        editing: true,
      },
      { when: "the app restarts", typed: "", restart: true, editing: false },
    ])(
      "stays in the chat as not sent, once, when $when",
      async ({ typed, restart, editing }) => {
        takenForSend([]);
        if (restart) await useInitialChatHandoffStore.persist.rehydrate();
        if (typed !== "")
          useComposerDraftStore
            .getState()
            .setSnapshot(ADDRESS, textDoc(typed), null);
        installHostDirectoryRows([TEAM]);
        const handle = actable();
        mountDriver(handle, () => editing);

        await waitFor(() => expect(notSent()).toEqual([OPENING]));
        await quiet();
        expect(notSent()).toEqual([OPENING]);
        expect(handoff()).toBeNull();
        expect(draftText()).toBe(typed);
        expect(sentIds(handle)).toEqual([]);
        expect(handle.store.getState().failedSendRestoration).toBeNull();
        expect(toast.warning).not.toHaveBeenCalled();
      },
    );

    it("keeps each message behind it with its own settings, and sends the one typed since", async () => {
      takenForSend([
        followUp("two", TYPED_BEFORE, STANDARD),
        followUp("three", TYPED_BEFORE, SETTINGS),
        followUp("four", TYPED_AFTER, STANDARD),
      ]);
      installHostDirectoryRows([TEAM]);
      const handle = actable();
      mountDriver(handle, () => false);

      await waitFor(() => expect(sentIds(handle)).toEqual(["four"]));
      await quiet();
      expect(notSent()).toEqual([
        OPENING,
        { messageId: "two", settings: STANDARD, reason: LINE },
        { messageId: "three", settings: SETTINGS, reason: LINE },
      ]);
      expect(draftText()).toBe("");
      expect(handoff()).toBeNull();
    });

    it("settles the messages behind it also when the transport gave it back", async () => {
      takenForSend([followUp("two", TYPED_BEFORE, STANDARD)]);
      const handle = actable();
      mountDriver(handle, () => false);
      await dispatchedResendContent(handle);
      act(() => {
        installHostDirectoryRows([TEAM]);
        // As the session leaves it once the writer dropped the message.
        handle.store.setState({ pendingActions: {}, pendingUserMessages: [] });
        keepUnsentMessage(OPENING_ROW);
      });

      await waitFor(() =>
        expect(notSent()).toEqual([
          OPENING,
          { messageId: "two", settings: STANDARD, reason: LINE },
        ]),
      );
      await quiet();
      expect(handoff()).toBeNull();
      expect(draftText()).toBe("");
    });

    it("is not sent after a restart while its row is there, whoever owns the computer now", async () => {
      takenForSend([]);
      keepUnsentMessage(OPENING_ROW);
      const handle = actable();
      mountDriver(handle, () => false);

      await waitFor(() => expect(handoff()).toBeNull());
      expect(sentIds(handle)).toEqual([]);
      expect(notSent()).toEqual([OPENING]);
    });

    it("is not kept or sent again once its row is gone, while a message behind it still waits", async () => {
      takenForSend([followUp("two", TYPED_AFTER, SETTINGS)]);
      installHostDirectoryRows([TEAM]);
      const handle = actable();
      const refused = vi.fn((_sent: { readonly messageId: string }) => null);
      handle.store.setState({ sendSeededUserMessage: refused });
      // A refused one waits on the handoff while an edit has the box.
      mountDriver(handle, () => true);
      await waitFor(() => expect(refused).toHaveBeenCalled());
      expect(notSent()).toEqual([OPENING]);
      act(() =>
        useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState()),
      );
      await quiet();

      expect(handoff()?.followUps).toMatchObject([{ messageId: "two" }]);
      expect(notSent()).toEqual([]);
      for (const [sent] of refused.mock.calls)
        expect(sent).toMatchObject({ messageId: "two" });
    });

    /** Only what is saved comes back, as when the app starts again. */
    async function startsAgain(): Promise<void> {
      cleanup();
      const disk = Object.entries({ ...localStorage });
      useInitialChatHandoffStore.setState(
        useInitialChatHandoffStore.getInitialState(),
      );
      localStorage.clear();
      for (const [key, value] of disk) localStorage.setItem(key, value);
      await useInitialChatHandoffStore.persist.rehydrate();
    }

    it.each([
      { owner: "the new one", row: TEAM, refused: false },
      { owner: "the first one", row: PERSONAL, refused: false },
      { owner: "the first one", row: PERSONAL, refused: true },
    ])(
      "stays removed after a restart while a message behind it waits, with $owner as owner (storage was full: $refused)",
      async ({ row, refused }) => {
        takenForSend([followUp("two", TYPED_AFTER, SETTINGS)]);
        installHostDirectoryRows([TEAM]);
        const before = actable();
        before.store.setState({ sendSeededUserMessage: () => null });
        const full = refused
          ? refuseWrites([STORE_KEYS.initialChatHandoff])
          : null;
        mountDriver(before, () => true);
        await waitFor(() => expect(notSent()).toEqual([OPENING]));
        await quiet();
        full?.restore();
        act(() => dropUnsentMessages(["msg-1"]));
        await startsAgain();
        expect(handoff()?.followUps).toMatchObject([{ messageId: "two" }]);

        installHostDirectoryRows([row]);
        const handle = actable();
        mountDriver(handle, () => false);
        await quiet();
        expect(sentIds(handle)).not.toContain("msg-1");
        expect(notSent().map((message) => message.messageId)).not.toContain(
          "msg-1",
        );
      },
    );

    it.each([
      { owner: "the new one", row: TEAM },
      { owner: "the first one", row: PERSONAL },
      { owner: "not readable", row: UNREADABLE },
    ])(
      "is saved later, never sent, when the connection gave it back and the chat could not save it, with $owner as owner",
      async ({ row }) => {
        takenForSend([]);
        const handle = actable();
        mountDriver(handle, () => false);
        await dispatchedResendContent(handle);
        const full = refuseUnsentWrites();
        act(() => {
          installHostDirectoryRows([TEAM]);
          handle.store.setState({
            pendingActions: {},
            pendingUserMessages: [],
          });
          keepUnsentMessage(OPENING_ROW);
        });

        await waitFor(() => expect(handoff()?.status).toBe("waitingChat"));
        expect(notSent()).toEqual([]);
        full.restore();
        await startsAgain();
        installHostDirectoryRows([row]);
        const again = actable();
        mountDriver(again, () => false);
        await waitFor(() => expect(notSent()).toEqual([OPENING]));
        await waitFor(() => expect(handoff()).toBeNull());
        expect(sentIds(again)).toEqual([]);
      },
    );

    it("stays in this window as not sent while neither copy can be saved", async () => {
      takenForSend([]);
      const handle = actable();
      mountDriver(handle, () => false);
      await dispatchedResendContent(handle);
      const full = refuseWrites([
        STORE_KEYS.unsentMessages,
        STORE_KEYS.initialChatHandoff,
      ]);
      act(() => {
        installHostDirectoryRows([TEAM]);
        handle.store.setState({ pendingActions: {}, pendingUserMessages: [] });
        keepUnsentMessage(OPENING_ROW);
      });
      await quiet();
      expect(notSent()).toEqual([OPENING]);

      full.restore();
      act(() => installHostDirectoryRows([UNREADABLE]));
      act(() => handle.store.setState({ messages: [] }));
      await waitFor(() => expect(handoff()).toBeNull());
      expect(useUnsentMessageStore.getState().unsavedIds.size).toBe(0);
      expect(notSent()).toEqual([OPENING]);
      expect(sentIds(handle)).toEqual([]);
    });

    it("keeps waiting, unsent, while the chat cannot save it", async () => {
      takenForSend([]);
      const full = refuseUnsentWrites();
      installHostDirectoryRows([TEAM]);
      const handle = actable();
      mountDriver(handle, () => false);
      await waitFor(() => expect(full.refused).not.toEqual([]));
      await quiet();
      full.restore();

      expect(sentIds(handle)).toEqual([]);
      expect(notSent()).toEqual([]);
      expect(draftText()).toBe("");
      expect(handoff()?.messageId).toBe("msg-1");
    });

    it.each([
      { owner: "the same", row: PERSONAL },
      { owner: "not readable", row: UNREADABLE },
    ])("is sent when the owner is $owner", async ({ row }) => {
      registerWaitingChatHandoff(textDoc("for my own computer"));
      installHostDirectoryRows([row]);
      const handle = actable();
      mountDriver(handle, () => false);

      await dispatchedResendContent(handle);
      expect(handle.store.getState().failedSendRestoration).toBeNull();
    });

    it("is sent when an older version saved it without an owner", async () => {
      registerWaitingChatHandoff(textDoc("for my own computer"));
      useInitialChatHandoffStore.setState((state) => ({
        handoffs: Object.fromEntries(
          Object.entries(state.handoffs).map(([key, handoff]) => [
            key,
            { ...handoff, hostOwner: undefined },
          ]),
        ),
      }));
      installHostDirectoryRows([TEAM]);
      const handle = actable();
      mountDriver(handle, () => false);

      await dispatchedResendContent(handle);
    });
  });

  describe("follow-ups behind an opening the host has", () => {
    interface FollowUp {
      readonly id: string;
      readonly hostOwner?: typeof TYPED_BEFORE | typeof TYPED_AFTER;
      readonly settings?: ChatRunSettings;
    }

    function confirmOpening(handle: ChatSessionStoreHandle): void {
      act(() => {
        handle.store.setState({
          messages: [
            {
              role: "user",
              messageId: "msg-1",
              sender: { type: "user", userId: USER_ID },
              message: {
                kind: "user",
                content: textDoc("first message"),
                browserAnnotations: [],
              },
              timestamp: 1,
              sessionAnchor: null,
            },
          ],
        });
      });
    }

    function waitingBehindOpening(
      followUps: readonly FollowUp[],
      queueEditOpen: boolean,
    ): ChatSessionStoreHandle {
      const handle = queuedBehindOpening(followUps);
      mountDriver(handle, () => queueEditOpen);
      return handle;
    }

    function queuedBehindOpening(
      followUps: readonly FollowUp[],
    ): ChatSessionStoreHandle {
      registerWaitingChatHandoff(textDoc("first message"));
      const store = useInitialChatHandoffStore.getState();
      store.markSending(SCOPE, CHAT_ID, "cai-1", "msg-1");
      store.attachFollowUps(
        SCOPE,
        CHAT_ID,
        "msg-1",
        followUps.map(({ id, ...rest }) => ({
          text: `words of ${id}`,
          messageId: id,
          clientActionId: `send-${id}`,
          ...rest,
        })),
      );
      return actable();
    }

    it("stay in the chat as not sent when it has no box to go to", async () => {
      const handle = queuedBehindOpening([
        { id: "one", hostOwner: TYPED_BEFORE },
      ]);
      mountDriverOn(
        handle,
        {
          ...plainRestoreTarget(handle.epicId, CHAT_ID),
          resolve: () => null,
        },
        () => false,
      );
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);

      await waitFor(() => {
        expect(notSent()).toEqual([
          { messageId: "one", settings: SETTINGS, reason: LINE },
        ]);
      });
      expect(sentIds(handle)).toEqual([]);
    });

    it("stay in the chat as not sent, each with its own settings, whatever the box holds", async () => {
      const handle = waitingBehindOpening(
        [
          { id: "one", hostOwner: TYPED_BEFORE },
          { id: "two", hostOwner: TYPED_BEFORE, settings: STANDARD },
        ],
        false,
      );
      useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, textDoc("being typed"), null);
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);

      await waitFor(() => expect(notSent()).toHaveLength(2));
      await quiet();
      expect(notSent()).toEqual([
        { messageId: "one", settings: SETTINGS, reason: LINE },
        { messageId: "two", settings: STANDARD, reason: LINE },
      ]);
      expect(draftText()).toBe("being typed");
      expect(sentIds(handle)).toEqual([]);
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it.each([
      { owner: "the same", hostOwner: TYPED_BEFORE, row: PERSONAL },
      { owner: "not readable", hostOwner: TYPED_BEFORE, row: UNREADABLE },
      { owner: "not saved", hostOwner: undefined, row: TEAM },
    ])("go out when the owner is $owner", async ({ hostOwner, row }) => {
      const handle = waitingBehindOpening([{ id: "one", hostOwner }], false);
      installHostDirectoryRows([row]);
      confirmOpening(handle);

      await waitFor(() => {
        expect(sentIds(handle)).toEqual(["one"]);
      });
      expect(draftText()).toBe("");
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it("send what was typed after the change, and keep only the rest", async () => {
      const handle = waitingBehindOpening(
        [
          { id: "one", hostOwner: TYPED_BEFORE },
          { id: "two", hostOwner: TYPED_AFTER },
        ],
        false,
      );
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);

      await waitFor(() => {
        expect(sentIds(handle)).toEqual(["two"]);
      });
      expect(notSent().map(({ messageId }) => messageId)).toEqual(["one"]);
      expect(draftText()).toBe("");
    });

    it("keep a later one only at its turn, after those still meant for this owner", async () => {
      const handle = waitingBehindOpening(
        [
          { id: "one", hostOwner: TYPED_AFTER },
          { id: "two", hostOwner: TYPED_BEFORE },
        ],
        false,
      );
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);

      await waitFor(() => {
        expect(notSent().map(({ messageId }) => messageId)).toEqual(["two"]);
      });
      expect(sentIds(handle)).toEqual(["one"]);
      await quiet();
      // Nothing is left to go, or to come back again, after a restart.
      await useInitialChatHandoffStore.persist.rehydrate();
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
          ?.followUps ?? [],
      ).toEqual([]);
    });

    it("stay in the chat as not sent when other settings were picked since", async () => {
      const handle = waitingBehindOpening(
        [{ id: "one", hostOwner: TYPED_BEFORE }],
        false,
      );
      useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, textDoc("being typed"), null);
      act(() => handle.store.getState().setCurrentComposerSettings(STANDARD));
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);

      await waitFor(() => {
        expect(notSent()).toEqual([
          { messageId: "one", settings: SETTINGS, reason: LINE },
        ]);
      });
      expect(draftText()).toBe("being typed");
      expect(sentIds(handle)).toEqual([]);
    });

    it("stay waiting, unsent, while they cannot be saved as not sent", async () => {
      const handle = waitingBehindOpening(
        [{ id: "one", hostOwner: TYPED_BEFORE, settings: STANDARD }],
        false,
      );
      const full = refuseUnsentWrites();
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);
      await waitFor(() => expect(full.refused).not.toEqual([]));
      await quiet();
      full.restore();

      expect(sentIds(handle)).toEqual([]);
      expect(draftText()).toBe("");
      expect(
        selectInitialChatHandoff(
          useInitialChatHandoffStore.getState(),
          SCOPE,
        )?.followUps?.map(({ messageId }) => messageId),
      ).toEqual(["one"]);
    });

    it("stay in the chat as not sent while a queue edit has the box", async () => {
      const handle = waitingBehindOpening(
        [{ id: "one", hostOwner: TYPED_BEFORE }],
        true,
      );
      installHostDirectoryRows([TEAM]);
      confirmOpening(handle);

      await waitFor(() => {
        expect(notSent()).toEqual([
          { messageId: "one", settings: SETTINGS, reason: LINE },
        ]);
      });
      expect(draftText()).toBe("");
      expect(sentIds(handle)).toEqual([]);
    });
  });
});
