/**
 * A hash-only refusal's inline retry carries a dispatch check: the send's
 * account write lifetime. The store reads it before dispatch, and the remote
 * transport reads it again when its scheduler first pulls the frame
 * (`OutboundChunkSource.mayBegin`, `RemoteSession.sendStreamFrame`). A Clear
 * from another desktop window landing between the two drops the frame there,
 * unsent, and the store must settle the send rather than keep it pending as
 * dispatched.
 *
 * The transport here is the remote session's own scheduler, paused while the
 * retry waits, as it is while a relay leg has no host behind it. Each frame
 * rides its own stream, so the streams written name the frames sent.
 */
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueuedManagedCommandItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { OutboundChunkSource } from "@traycer/protocol/host-transport/chunking";
import { MuxFrameType, QosClass } from "@traycer/protocol/host-transport/mux";
import { PriorityScheduler } from "@traycer/protocol/host-transport/remote/scheduler";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createChatSessionStore,
  retireSendReturnedToDraft,
  type ChatSendRestore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES,
  CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
  chatWholeSetSliceBytes,
  legacyTranscriptResidencyBytes,
} from "@/stores/replica-memory/chat-window-budget";
import { createChatOwnedStateAccount } from "@/stores/replica-memory/chat-owned-state-account";
import {
  getProcessMemoryAccountant,
  resetProcessMemoryRuntimeForTests,
} from "@/stores/replica-memory/process-memory-accountant";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { captureComposerDraftDeliveries } from "@/lib/drafts/draft-mirror-coordinator";
import {
  putDraftBlobs,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const EPIC_ID = "epic-queue-drop";
const CHAT_ID = "chat-queue-drop";
const OWNER_ID = "owner-queue-drop";
const HOST_ID = "host-a";
const IMAGE_BYTES = new Uint8Array([1, 2, 3, 4]);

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

const OK_CLIENT: DraftBlobClient = {
  request: ((_method, _params) =>
    Promise.resolve({
      ok: true as const,
    })) as HostRequester<HostRpcRegistry>["request"],
  requestWithOptions: ((_method, _params) =>
    Promise.resolve({
      ok: true as const,
    })) as HostRequester<HostRpcRegistry>["requestWithOptions"],
};

/** A managed command the host already holds: a send now queues behind it. */
const BUSY_QUEUE: readonly ChatQueuedManagedCommandItem[] = [
  {
    kind: "managed-command",
    queueItemId: "queue-seed",
    commandId: "queue-seed-command",
    description: "bun test --watch",
    monitoring: true,
    hostId: null,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1000,
    updatedAt: 1000,
  },
];

async function seedConfirmedImage(): Promise<string> {
  await putAndEnd(startImageWrite(), IMAGE_BYTES);
  const digest = await crypto.subtle.digest("SHA-256", IMAGE_BYTES);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  expect(await putDraftBlobs(HOST_ID, OK_CLIENT, [hash], OWNER_ID)).toEqual([
    hash,
  ]);
  return hash;
}

function hashOnlyContent(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "image-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          size: 128,
          hash,
        },
      },
      { type: "paragraph", content: [{ type: "text", text: "look at this" }] },
    ],
  };
}

/** The remote session's outbound scheduler, with what it wrote. */
interface RemoteTransport {
  readonly scheduler: PriorityScheduler;
  /** Frames in send order; frame `i` rides stream `i + 1`. */
  readonly frames: ChatSubscribeClientFrame[];
  readonly writtenStreams: number[];
  /** A write failure ends the connection: the session recovers from it. */
  readonly connectionErrors: unknown[];
  /** The stream client's send: queues `frame` on a stream of its own. */
  send(frame: ChatSubscribeClientFrame): void;
  /** Resolves once `count` frames have been sent. */
  sent(count: number): Promise<void>;
}

function createTransport(): RemoteTransport {
  const frames: ChatSubscribeClientFrame[] = [];
  const writtenStreams: number[] = [];
  const connectionErrors: unknown[] = [];
  const waiting: { readonly count: number; readonly resolve: () => void }[] =
    [];
  const scheduler = new PriorityScheduler({
    write: (frame) => {
      writtenStreams.push(frame.streamId);
      return Promise.resolve();
    },
    onWriteError: (error) => {
      connectionErrors.push(error);
    },
    initialBulkCredits: 1_000_000,
    now: undefined,
  });
  scheduler.pause();
  return {
    scheduler,
    frames,
    writtenStreams,
    connectionErrors,
    send: (frame) => {
      frames.push(frame);
      scheduler.enqueue(
        new OutboundChunkSource(
          {
            type: MuxFrameType.STREAM_FRAME,
            streamId: frames.length,
            qos: QosClass.INTERACTIVE,
            json: { kind: frame.kind },
            binary: null,
            dispatchIsCurrent: () => hostDispatchIsCurrent(frame),
          },
          () => 0,
          false,
        ),
      );
      for (const waiter of waiting.splice(0)) {
        if (frames.length >= waiter.count) waiter.resolve();
        else waiting.push(waiter);
      }
    },
    sent: (count) => {
      if (frames.length >= count) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push({ count, resolve });
      return promise;
    },
  };
}

/** Resume the scheduler until it has pulled everything queued, then hold it. */
async function pull(transport: RemoteTransport): Promise<void> {
  transport.scheduler.resume();
  await transport.scheduler.writeSettled();
  transport.scheduler.pause();
}

function wasWritten(
  transport: RemoteTransport,
  frame: ChatSubscribeClientFrame,
): boolean {
  return transport.writtenStreams.includes(transport.frames.indexOf(frame) + 1);
}

interface OpenStore {
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
}

function createStore(transport: RemoteTransport): OpenStore {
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
    streamClientFactory: (_epicId, _chatId, next) => {
      callbacks = next;
      return {
        sendAction: (frame) => {
          transport.send(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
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
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function emitOwnerSnapshot(
  callbacks: ChatStreamCallbacks,
  queueItems: readonly ChatQueuedManagedCommandItem[],
): void {
  callbacks.onConnectionStatus("open", null, null, null);
  const chat: Chat = {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: "test-host",
    title: "Host Chat",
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
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      // Stated, so the connection's own verdict is `allowed`: a snapshot that
      // leaves them out reads as "missing chat facts", which a retry may not
      // send on.
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: {
        status: queueItems.length > 0 ? "running" : "idle",
        items: [...queueItems],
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
    },
  });
}

let main: DesktopStateTestMain | null = null;
let ledger: LandingSendsTestMain | null = null;
let handle: ChatSessionStoreHandle | null = null;

beforeEach(() => {
  installFreshIndexedDb();
});

afterEach(async () => {
  handle?.dispose();
  handle = null;
  resetDraftBlobTransportForTests();
  useWorktreeIntentStagingStore.getState().resetForTests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  await ledger?.close();
  ledger = null;
  await main?.close();
  main = null;
});

interface Opened {
  readonly main: DesktopStateTestMain;
  readonly sends: LandingSendsTestMain;
  readonly transport: RemoteTransport;
  readonly store: OpenStore;
  readonly handle: ChatSessionStoreHandle;
}

/** A signed-in desktop window with the chat open, its host at `queueItems`. */
async function openChat(
  queueItems: readonly ChatQueuedManagedCommandItem[],
): Promise<Opened> {
  const opened = await DesktopStateTestMain.create();
  main = opened;
  await openDesktopPreferences(opened.bridge);
  const sends = await LandingSendsTestMain.attach(
    opened.service,
    opened.directory,
    new ManualSendsClock(),
  );
  ledger = sends;
  installDesktopLandingSends(sends.openWindow("window-1").landingSends);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
  });
  const transport = createTransport();
  const store = createStore(transport);
  handle = store.handle;
  emitOwnerSnapshot(store.callbacks(), queueItems);
  return { main: opened, sends, transport, store, handle: store.handle };
}

/**
 * Sends `content`, has the host refuse it for bytes it does not hold, and
 * returns the retry the store then queued for the scheduler, not yet pulled.
 */
async function sendUntilRetryQueued(
  opened: Opened,
  content: JsonContent,
  restore: ChatSendRestore,
): Promise<{
  readonly messageId: string;
  readonly retry: Extract<ChatSubscribeClientFrame, { kind: "send" }>;
}> {
  const { transport, store } = opened;
  const sent = opened.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: buildAttachmentsFromJSONContent(content),
    deliveryPolicy: "auto",
    restore,
  });
  if (sent === null) throw new Error("sendMessage was refused");
  await pull(transport);
  store.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: sent.clientActionId,
    action: "send",
    status: "rejected",
    reason: "Host does not hold this digest.",
    code: "MISSING_ATTACHMENT_BYTES",
    cause: "not-on-host",
    backgroundStopTaskIds: [],
    token: null,
  });
  // The inline retry is queued: the store's own checks passed.
  await transport.sent(2);
  expect(transport.frames).toHaveLength(2);
  const retry = transport.frames[1];
  if (retry.kind !== "send") throw new Error("expected the retry's send");
  expect(retry.messageId).toBe(sent.messageId);
  expect(hostDispatchIsCurrent(retry)).toBe(true);
  return { messageId: sent.messageId, retry };
}

/** Another window clears local app state; the scheduler then pulls the retry. */
async function clearThenPull(opened: Opened): Promise<void> {
  await opened.main.openWindow("window-2").clear({ requestId: "clear" });
  await pull(opened.transport);
}

function retrySettled(
  state: ChatSessionState,
  retry: Extract<ChatSubscribeClientFrame, { kind: "send" }>,
): boolean {
  return !Object.hasOwn(state.pendingActions, retry.clientActionId);
}

it.each(["keep", "withdraw", "retry then withdraw", "retry"] as const)(
  "checks the original send at first byte after a relay pause (%s)",
  async (action) => {
    const { store, handle, transport } = await openChat([]);
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "one message" }] },
      ],
    };
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.advanceTimersByTime(500);
    const sent = handle.store.getState().sendMessage({
      content: sendable(content),
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: [] },
    });
    if (sent === null) throw new Error("expected a send");
    const first = transport.frames[0];
    expect(hostDispatchIsCurrent(first)).toBe(true);
    const retry = action === "retry then withdraw" || action === "retry";
    if (retry) {
      vi.advanceTimersByTime(30_000);
      expect(
        await handle.store.getState().recoverUnsentMessage(sent.messageId, {
          kind: "retry",
          prepare: (dispatch, { settings }) =>
            dispatch(sendable(content), settings),
        }),
      ).toBe(true);
      expect(transport.frames).toHaveLength(2);
    }
    vi.advanceTimersByTime(4_500);
    store.callbacks().onConnectionStatus("reconnecting", null, null, "held");
    vi.advanceTimersByTime(25_500);
    expect(
      handle.store.getState().unconfirmedSendActionIds.has(sent.clientActionId),
    ).toBe(true);
    if (action === "withdraw" || action === "retry then withdraw")
      retireSendReturnedToDraft(handle.store, sent.messageId);
    vi.advanceTimersByTime(9_500);
    store.callbacks().onConnectionStatus("open", null, null, "continued");
    vi.useRealTimers();
    await pull(transport);
    const written = transport.frames.filter(
      (frame) => frame.kind === "send" && wasWritten(transport, frame),
    );
    if (action === "keep") expect(written).toEqual([first]);
    else if (action === "retry") {
      expect(written).toHaveLength(1);
      expect(written[0]).toBe(transport.frames[1]);
    } else expect(written).toEqual([]);
    expect(transport.connectionErrors).toEqual([]);
  },
);

it("does not keep a retry pending as sent when the transport drops it at its first pull after another window's Clear", async () => {
  const opened = await openChat([]);
  const content = hashOnlyContent(await seedConfirmedImage());
  const { retry } = await sendUntilRetryQueued(opened, content, {
    content,
    browserAnnotations: [],
  });

  await clearThenPull(opened);

  // The scheduler dropped it unsent.
  expect(wasWritten(opened.transport, retry)).toBe(false);
  expect(opened.transport.scheduler.queuedCount()).toBe(0);
  // The host was never sent it and no answer will come: no pending action and
  // no echo stays behind.
  expect(retrySettled(opened.handle.store.getState(), retry)).toBe(true);
  expect(
    opened.handle.store
      .getState()
      .pendingUserMessages.map((message) => message.clientActionId),
  ).not.toContain(retry.clientActionId);
});

it("removes a queued retry's row and settles desktop main's draft take as not delivered when the transport drops it", async () => {
  const opened = await openChat(BUSY_QUEUE);
  const content = hashOnlyContent(await seedConfirmedImage());
  const address = { epicId: EPIC_ID, chatId: CHAT_ID };
  useComposerDraftStore.getState().replaceDraft(address, content, null);
  await opened.main.flush();
  if (readComposerDraftSnapshot(address).draftId === null)
    throw new Error("expected the composer's draft");
  const { draftDeliveries } = captureComposerDraftDeliveries(address, HOST_ID);
  expect(draftDeliveries).toHaveLength(1);
  const { messageId, retry } = await sendUntilRetryQueued(opened, content, {
    content,
    browserAnnotations: [],
    draftDeliveries,
  });
  const retryRow = optimisticQueuedItemId(retry.clientActionId);
  expect(
    opened.handle.store.getState().queue.items.map((item) => item.queueItemId),
  ).toContain(retryRow);
  const ledgerPath = join(opened.main.directory, "landing-sends.json");
  await opened.main.flush();
  expect(await readFile(ledgerPath, "utf8")).toContain(messageId);

  await clearThenPull(opened);

  expect(wasWritten(opened.transport, retry)).toBe(false);
  expect(retrySettled(opened.handle.store.getState(), retry)).toBe(true);
  expect(
    opened.handle.store.getState().queue.items.map((item) => item.queueItemId),
  ).not.toContain(retryRow);
  // Main settled the take as not delivered: the cleared draft is not handed
  // back, and its send leaves the ledger.
  await opened.main.flush();
  await opened.sends.close();
  ledger = null;
  expect(await readFile(ledgerPath, "utf8")).not.toContain(messageId);
});

it("settles the chat's memory budget to its state once the transport drops a queued retry whose row held the image", async () => {
  resetProcessMemoryRuntimeForTests();
  const opened = await openChat(BUSY_QUEUE);
  const content = hashOnlyContent(await seedConfirmedImage());
  const { retry } = await sendUntilRetryQueued(opened, content, {
    content,
    browserAnnotations: [],
  });
  const retryRow = optimisticQueuedItemId(retry.clientActionId);
  expect(
    opened.handle.store.getState().queue.items.map((item) => item.queueItemId),
  ).toContain(retryRow);

  await clearThenPull(opened);
  expect(retrySettled(opened.handle.store.getState(), retry)).toBe(true);

  const state = opened.handle.store.getState();
  const ownedStateAccount = createChatOwnedStateAccount();
  ownedStateAccount.update(state);
  const plane = getProcessMemoryAccountant()
    .snapshot()
    .planes.find(({ planeId }) => planeId === BUDGET_PLANE_IDS.chatWindows);
  expect(plane?.settledBytes).toBe(
    legacyTranscriptResidencyBytes(state.messages, state.events) +
      chatWholeSetSliceBytes({
        queue: state.queue,
        pendingApprovals: state.pendingApprovals,
        pendingFileEditApprovals: state.pendingFileEditApprovals,
        pendingInterviews: state.pendingInterviews,
        pendingRequests: state.pendingRequests,
        backgroundItems: state.backgroundItems,
        managedCommands: state.managedCommands,
      }) +
      CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
      (state.messages.length + state.events.length) *
        CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES +
      ownedStateAccount.size().estimatedHeapBytes,
  );
});

it("retires the retry's sweep evidence when the transport drops it", async () => {
  const stagingKey: WorktreeStagingKey = {
    surface: "owner",
    hostId: HOST_ID,
    epicId: EPIC_ID,
    ownerKind: "chat",
    ownerId: CHAT_ID,
  };
  // Only an import or worktree entry can be reported swept.
  const intent: WorktreeIntent = {
    entries: [
      {
        kind: "import",
        workspacePath: "/repo-queue-drop",
        worktreePath: "/repo-queue-drop",
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };
  const opened = await openChat([]);
  useWorktreeIntentStagingStore.getState().stageIntent(stagingKey, intent);
  const content = hashOnlyContent(await seedConfirmedImage());
  const { retry } = await sendUntilRetryQueued(opened, content, {
    content,
    browserAnnotations: [],
  });
  expect(retry.worktreeIntent).toEqual(intent);
  // The host sweeps the path while the retry waits: the store folds the fact
  // into the retry's own sweep evidence.
  useWorktreeIntentStagingStore
    .getState()
    .purgeRemovedWorktreeIntents(HOST_ID, {
      worktreePaths: new Set(["/repo-queue-drop"]),
      branches: [],
    });

  // The evidence map is private to the store; a spy on the map prototype
  // sees its entry for the retry deleted.
  const deleteDescriptor = Object.getOwnPropertyDescriptor(
    Map.prototype,
    "delete",
  );
  if (
    deleteDescriptor === undefined ||
    typeof deleteDescriptor.value !== "function"
  )
    throw new Error("Expected Map.prototype.delete to exist.");
  const originalDelete = deleteDescriptor.value as (
    this: Map<unknown, unknown>,
    key: unknown,
  ) => boolean;
  const retiredEvidence: unknown[] = [];
  const deleteSpy = vi
    .spyOn(Map.prototype, "delete")
    .mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
      if (key === retry.clientActionId && this.has(key))
        retiredEvidence.push(this.get(key));
      return originalDelete.call(this, key);
    });
  onTestFinished(() => {
    deleteSpy.mockRestore();
  });

  await clearThenPull(opened);

  expect(retrySettled(opened.handle.store.getState(), retry)).toBe(true);

  expect(wasWritten(opened.transport, retry)).toBe(false);
  expect(retiredEvidence).toContainEqual({
    worktreePaths: new Set(["/repo-queue-drop"]),
    branches: [],
  });
});

it("keeps the remote connection when a store subscriber throws while the dropped retry settles", async () => {
  const opened = await openChat([]);
  const content = hashOnlyContent(await seedConfirmedImage());
  const { retry } = await sendUntilRetryQueued(opened, content, {
    content,
    browserAnnotations: [],
  });
  const fault = new Error("subscriber failed");
  // Every uncaught error is recorded: the suite ignores them by config, so a
  // stray one must fail this case rather than pass unseen.
  const surfaced: unknown[] = [];
  const onUncaught = (error: unknown): void => {
    surfaced.push(error);
  };
  process.on("uncaughtException", onUncaught);
  // It throws once, at the settle, and not again at the store's teardown.
  const unsubscribe = opened.handle.store.subscribe((state) => {
    if (!retrySettled(state, retry)) return;
    unsubscribe();
    throw fault;
  });
  onTestFinished(() => {
    unsubscribe();
    process.off("uncaughtException", onUncaught);
  });

  // The settle, and the throw inside it, run during the pull this awaits.
  await clearThenPull(opened);

  expect(retrySettled(opened.handle.store.getState(), retry)).toBe(true);
  expect(opened.transport.connectionErrors).toEqual([]);
  // The fault still surfaces, once, outside the scheduler.
  expect(surfaced).toEqual([fault]);
});
