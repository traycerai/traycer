import type { ListChatRecordsResponseV116 } from "@traycer/protocol/host/epic/chat-records";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  chatRecoveryDraftId,
  HELD_LANDING_SEND_DEADLINE_MS,
  type DesktopDraftDelivery,
} from "@traycer-clients/shared/landing-send-operations";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatQueueState } from "@traycer/protocol/host/agent/gui/subscribe";
import { expect, it, vi } from "vitest";
import {
  type DraftDocument,
  type DraftsUpsertResponse,
  type DraftWrite,
} from "@traycer/protocol/host/drafts/schemas";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { QueryClient } from "@tanstack/react-query";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  HostClient,
  type VersionedHostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import { join } from "node:path";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  FaultyLandingSendsFs,
  LandingSendsTestMain,
} from "./landing-sends-test-main";
import {
  ManualSendsClock,
  UndeliveredSendsTestMain,
} from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  pendingSend,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { ReturnedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { createStubBrowserAnnotationPayloadFor } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  holdComposerProjections,
  identity,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

const harness = createMirroredDraftDeliveryHarness();

const {
  alignRendererLaunchTime,
  openRenderer,
  openRendererBeforeSnapshot,
  start,
  cleanup,
} = harness;

const editedContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "only in W2" }] },
  ],
};

function readSuccessor(renderer: Renderer, predecessorId: string) {
  const row = renderer.composer.readComposerDraftSnapshot(address);
  expect(row.content).toEqual(editedContent);
  const { draftId } = row;
  if (draftId === null) throw new Error("expected a saved successor");
  expect(draftId).not.toBe(predecessorId);
  return { ...row, draftId };
}

async function beginSuccessorUpsert(
  renderer: Renderer,
  draft: string | (() => Promise<string>),
  owner: string,
  hostRows: Map<string, DraftDocument> | undefined,
): Promise<() => Promise<void>> {
  const sent = Promise.withResolvers<DraftWrite>();
  const acknowledged = Promise.withResolvers<DraftsUpsertResponse>();
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  messenger.setHandlerAtVersion(
    "drafts.list",
    DRAFT_LIST_OPTIONS.callerVersion,
    () => ({
      drafts: [...(hostRows?.values() ?? [])],
      tombstones: [],
      snapshotSeq: 0,
    }),
  );
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
    ({ draft }) => {
      sent.resolve(draft);
      return acknowledged.promise;
    },
  );
  messenger.setHandlerAtVersion(
    "drafts.delete",
    { major: 1, minor: 0 },
    ({ draftId }) => ({ deleted: hostRows?.delete(draftId) === true }),
  );
  const entry = { ...mockLocalHostEntry, hostId: owner };
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (id) => (id === owner ? entry : null),
    messenger,
  });
  host.setRequestContext(
    createRequestContextFixture({
      identity: {
        userId: target.accountId,
        username: target.accountId,
        providerHandle: null,
      },
      origin: "renderer",
    }),
  );
  cleanup.push(() => host.dispose());
  const session = renderer.mirror.acquireDraftMirrorSession({
    hostId: owner,
    streamClient: fakeDraftStreamClient(),
    timing: undefined,
    client: host.createRequester(entry),
  });
  cleanup.push(() => renderer.mirror.releaseDraftMirrorSession(owner));
  renderer.mirror.bindComposerDraftHost(address, owner);
  const draftId = typeof draft === "string" ? draft : await draft();
  const upload = session.flush(typeof draft === "string" ? [draftId] : null);
  const write = await Promise.race([
    sent.promise,
    upload.then(() => {
      throw new Error("the successor flush finished without dispatching");
    }),
  ]);
  expect(write.draftId).toBe(draftId);
  if (write.kind !== "chat-composer")
    throw new Error("expected a composer upsert");
  return () => {
    const draft: DraftDocument = {
      ...write,
      revision: 1,
      ownerHostId: owner,
      supersedes: null,
      origin: "own",
      adoption: { state: "adopted", hostId: owner },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
    };
    hostRows?.set(draft.draftId, draft);
    acknowledged.resolve({ draft });
    return upload;
  };
}

function hostDeleteConfirmed(
  renderer: Renderer,
  draftId: string,
  hostId: string,
): Promise<void> {
  const confirmed = Promise.withResolvers<void>();
  const bridge = renderer.landingSends;
  const call = bridge.call.bind(bridge);
  const observe = vi.spyOn(bridge, "call").mockImplementation((request) => {
    const answer = call(request);
    if (
      request.kind === "confirm-delete" &&
      request.draftId === draftId &&
      request.hostId === hostId &&
      answer.kind === "delete-confirmed"
    ) {
      observe.mockRestore();
      confirmed.resolve();
    }
    return answer;
  });
  cleanup.push(() => observe.mockRestore());
  return confirmed.promise;
}

async function unverifyOpeningAccount(): Promise<void> {
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const auth = useAuthStore.getState();
  if (auth.profile === null || auth.contextMetadata === null)
    throw new Error("expected the saved identity");
  auth.setUnverifiedSession(auth.profile, auth.contextMetadata);
}

function installFifoTakeLocks(): {
  readonly requests: string[];
  readonly restore: () => void;
} {
  const requests: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  let unlocked = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(
        name: string,
        _options: LockOptions,
        callback: (lock: Lock) => Promise<unknown>,
      ): Promise<unknown> {
        requests.push(name);
        const result = unlocked.then(() =>
          callback({ name, mode: "exclusive" }),
        );
        unlocked = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  return {
    requests,
    restore: () => {
      if (previous === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", previous);
    },
  };
}

function mirroredDraft(input: {
  readonly draftId: string;
  readonly kind: "chat-composer" | "new-chat";
  readonly chatId: string | null;
  readonly content: JsonContent;
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: input.kind,
    target: { epicId: address.epicId, chatId: input.chatId, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: target.hostId,
    origin: "own",
    adoption: { state: "adopted", hostId: target.hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: input.content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

async function seedMirroredModalDraft(renderer: Renderer, draftId: string) {
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId,
      kind: "new-chat",
      chatId: null,
      content: MESSAGE_CONTENT,
    }),
  );
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const patch =
    modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
      address.epicId
    ];
  if (patch?.draftId !== draftId)
    throw new Error("expected the mirrored modal draft");
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("expected the taken modal row");
  return { draftId, target, source };
}

/** The mirrored modal draft with a folder picked and then set aside. */
async function setModalFoldersAside(draft: DesktopDraftDelivery) {
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const { emptyLandingDraftWorkspaceSnapshot } =
    await import("@/stores/home/landing-draft-store");
  const newBot = modal.useNewConversationModalStore;
  newBot
    .getState()
    .addResolvedFolders(address.epicId, emptyLandingDraftWorkspaceSnapshot(), [
      {
        path: "/work/app",
        name: "app",
        repoIdentifier: null,
        hostId: target.hostId,
      },
    ]);
  newBot.getState().keepWorkspaceAside(address.epicId);
  modal.recordNewChatAuthoredEdit(address.epicId);
  const patch = newBot.getState().draftPatchesByEpicId[address.epicId];
  if (patch === undefined) throw new Error("expected the modal draft");
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("expected the taken modal row");
  return { ...draft, source };
}

async function openRecoveryDrafts(
  ledger: LandingSendsTestMain,
  windowId: string,
) {
  const window = ledger.openWindow(windowId);
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  landing.setLandingDraftDesktopProjectionBridge(projection);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  window.onSnapshot(landing.applyLandingDraftDesktopProjection);
  cleanup.push(() => projection.dispose());
  return { window, landing };
}

async function confirmModalDraftDelete(
  ledger: LandingSendsTestMain,
  host: {
    readonly messenger: MockHostMessenger<typeof hostRpcRegistry>;
    readonly client: VersionedHostRequester<typeof hostRpcRegistry>;
  },
  draftId: string,
  status: "signed-in" | "unverified",
): Promise<void> {
  const deleted = vi.fn((request: { readonly draftId: string }) => ({
    deleted: request.draftId === draftId,
  }));
  host.messenger.setHandlerAtVersion(
    "drafts.delete",
    { major: 1, minor: 0 },
    deleted,
  );
  if (status === "unverified") {
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({ status: "signed-in" });
  }
  const { registerPersonalDraftComputers, forgetDraftComputers } =
    await import("@/lib/drafts/__tests__/draft-computers");
  registerPersonalDraftComputers(target.accountId, [target.hostId]);
  cleanup.push(forgetDraftComputers);
  const { startHeldLandingSends } =
    await import("@/lib/epics/held-landing-sends");
  cleanup.push(
    startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: (hostId) =>
        hostId === target.hostId ? host.client : null,
    }),
  );
  await vi.waitFor(() => {
    expect(deleted).toHaveBeenCalledExactlyOnceWith({
      draftId: draftId,
    });
    expect(ledger.view().deliveries).toMatchObject([
      { draftId: draftId, deleteTarget: null },
    ]);
  });
}

async function dispatchSandboxFallback(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<{
  draftId: string;
  messageId: string;
  clientActionId: string;
  sandboxSendId: string;
}> {
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  modal.useNewConversationModalStore
    .getState()
    .setContent(address.epicId, MESSAGE_CONTENT);
  const patch =
    modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
      address.epicId
    ];
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the originating modal draft");
  const { draftId } = patch;
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("expected desktop draft admission");
  await main.flush();
  const sandboxSendId = crypto.randomUUID();
  const drafts = [{ draftId, target, source, sandboxSendId }];
  expect(
    renderer.port.reserveDesktopSandboxDraft(
      sandboxSendId,
      address.epicId,
      target.accountId,
      drafts,
    ),
  ).toBe(true);
  const messageId = crypto.randomUUID();
  const clientActionId = crypto.randomUUID();
  const input = {
    clientActionId,
    messageId,
    content: sendable(MESSAGE_CONTENT),
    settings: PICKED_SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    worktreeIntent: null,
  };
  expect(
    renderer.port.trackDesktopChatDraftSend(
      { ...address, ...target },
      messageId,
      drafts,
      input,
    ),
  ).toBe(true);
  const { store } = renderer.session.handle;
  expect(
    store.getState().sendSeededUserMessage({
      ...input,
      sender: { type: "user", userId: target.accountId },
      draftDeliveries: drafts,
    })?.messageId,
  ).toBe(messageId);
  return { draftId, messageId, clientActionId, sandboxSendId };
}

async function dispatchTaskChatForReturn(
  main: DesktopStateTestMain,
  renderer: Renderer,
  attachment: "browser annotation" | "image" | null,
): Promise<{ draftId: string; messageId: string; clientActionId: string }> {
  const { composer, session } = renderer;
  const content: JsonContent =
    attachment === "image"
      ? {
          ...MESSAGE_CONTENT,
          content: [
            ...(MESSAGE_CONTENT.content ?? []),
            {
              type: "imageAttachment",
              attrs: {
                id: "recovery-image",
                hash: "a".repeat(64),
                fileName: "recovery.png",
                mimeType: "image/png",
                size: 68,
              },
            },
          ],
        }
      : MESSAGE_CONTENT;
  composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, content, null);
  if (attachment === "browser annotation") {
    const { payload } = createStubBrowserAnnotationPayloadFor({
      annotationId: "recovered-browser-annotation",
      tabId: "browser-tab",
      sessionId: "browser-session",
      comment: "Check the marked region",
    });
    composer.useComposerDraftStore.getState().addBrowserAnnotation(address, {
      ...payload,
      kind: "browser-annotation",
      source: {
        kind: "browser",
        tabId: payload.tabId,
        sessionId: payload.sessionId,
        origin: payload.origin,
        pageUrl: payload.pageUrl,
        pageTitle: payload.pageTitle,
      },
      imageHash: "a".repeat(64),
      imageFileName: "annotation.png",
    });
  }
  const { draftId, browserAnnotations } =
    composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the originating chat draft");
  await main.flush();
  const sent = session.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content,
      browserAnnotations,
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
  if (sent === null) throw new Error("expected the original Send");
  return {
    draftId,
    messageId: sent.messageId,
    clientActionId: sent.clientActionId,
  };
}

async function clearWithUnreadSendLedger(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  requestId: string,
): Promise<void> {
  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("temporarily unreadable landing sends");
  });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    const before = main.service.publishedClearRevision();
    const cleared = await main.service.clear({ requestId });
    expect(cleared.revision).toBeGreaterThan(before);
  } finally {
    read.mockRestore();
  }
}

async function reopenSuccessorObserver(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  unreadLedger: boolean,
  snapshot: "mounted" | "before-snapshot",
) {
  await ledger.close();
  let activeMain = main;
  if (unreadLedger) {
    await main.quit();
    activeMain = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = activeMain;
  }
  const active = await LandingSendsTestMain.attach(
    activeMain.service,
    activeMain.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  if (unreadLedger) {
    await clearWithUnreadSendLedger(activeMain, active, "second-clear");
    active.store.load();
    await activeMain.service.clear({ requestId: "clear-after-recovery" });
  }
  alignRendererLaunchTime(active.clock);
  return {
    activeMain,
    active,
    observer:
      snapshot === "mounted"
        ? await openRenderer(activeMain, active, "after-restart")
        : await openRendererBeforeSnapshot(
            activeMain,
            active,
            "after-restart",
            null,
          ),
  };
}

async function reopenWithUnreadOwner(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
) {
  await ledger.close();
  await main.quit();
  const draftFile = join(main.directory, "composer-drafts-by-task.json");
  let readable = false;
  const activeMain = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      readFile: (path) => {
        if (path !== draftFile || readable)
          return nodeDesktopStateFs.readFile(path);
        return Promise.reject(
          Object.assign(new Error("cannot read draft row"), { code: "EACCES" }),
        );
      },
    },
  );
  harness.preferences = activeMain;
  const active = await LandingSendsTestMain.attach(
    activeMain.service,
    activeMain.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  expect(active.store.retirementReady()).toBe(true);
  const before = activeMain.service.publishedClearRevision();
  const cleared = await activeMain.service.clear({
    requestId: "clear-while-unread",
  });
  readable = true;
  expect(cleared.revision).toBeGreaterThan(before);
  alignRendererLaunchTime(active.clock);
  return {
    activeMain,
    active,
    observer: await openRenderer(activeMain, active, "after-owner-recovery"),
  };
}

function queueWithPrompt(content: JsonContent): ChatQueueState {
  return {
    status: "idle",
    items: [
      {
        kind: "prompt",
        queueItemId: "q1",
        messageId: "queued-message",
        message: {
          kind: "user",
          content,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: target.accountId },
        settings: PICKED_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function submitTrackedQueueEdit(
  renderer: Renderer,
  queue: ChatQueueState,
  intent: "save" | "steer",
): string {
  renderer.session
    .callbacks()
    .onQueueChanged({ ...base, kind: "queueChanged", queue });
  const editId = renderer.session.handle.store.getState().submitQueueEdit({
    queueItemId: "q1",
    editSessionId: "edit-1",
    content: sendable(editedContent),
    restore: {
      content: editedContent,
      browserAnnotations: [],
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
    settings: PICKED_SETTINGS,
    intent,
    steerRestartConfirmed: false,
    steerInitiatorId: "tile-1",
  });
  if (editId === null)
    throw new Error("expected the real queue edit to dispatch");
  return editId;
}

function reconnectWithQueue(renderer: Renderer, queue: ChatQueueState): void {
  const callbacks = renderer.session.callbacks();
  callbacks.onConnectionStatus("closed", null, null, null);
  renderer.chat.emitLegacySnapshot(
    {
      ...callbacks,
      onSnapshot(frame) {
        callbacks.onSnapshot({
          ...frame,
          snapshot: { ...frame.snapshot, queue },
        });
      },
    },
    identity,
    { pendingFallback: undefined, pendingReturn: undefined },
  );
}

function windowedProofSnapshot(input: {
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly queue: ChatQueueState;
  readonly tailMessages: readonly Message[];
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const derived: ChatTranscriptDerived = {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    interviewAnswerability: [],
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  };
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: identity.epicId,
    chatId: identity.chatId,
    snapshot: {
      chat: {
        id: identity.chatId,
        parentId: null,
        userId: identity.userId,
        hostId: identity.hostId,
        title: "Viewport hydration",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: identity.userId, canAct: true },
      queue: input.queue,
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 1,
      rowCount: input.rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: input.tailFromOrdinal,
        messages: [...input.tailMessages],
        events: [],
      },
      derived,
    },
  };
}

async function startWindowedQueueEdit() {
  const { main, ledger, renderer: sender } = await start();
  sender.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  const { draftId } = sender.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the edit draft");
  await main.flush();
  const actionId = submitTrackedQueueEdit(
    sender,
    queueWithPrompt(MESSAGE_CONTENT),
    "save",
  );
  sender.composer.detachComposerDraftAfterDispatch(address);

  const callbacks = sender.session.callbacks();
  callbacks.onConnectionStatus("closed", null, null, null);
  callbacks.onConnectionStatus("open", null, null, null);
  return { main, ledger, sender, draftId, actionId, callbacks };
}

const unrelatedTailMessage: Message = {
  role: "user",
  messageId: "unrelated-later-message",
  sender: { type: "user", userId: target.accountId },
  message: { kind: "user", content: MESSAGE_CONTENT, browserAnnotations: [] },
  timestamp: 3,
  sessionAnchor: null,
};

function registerResumedOpenings(
  cases: readonly (
    | readonly ["modal", "signed-in", "on time"]
    | readonly ["side chat", "signed-in", "on time"]
    | readonly ["modal", "unverified", "on time"]
    | readonly ["modal", "signed-in", "after a slow reply"]
    | readonly ["side chat", "signed-in", "after a transport timeout"]
    | readonly ["modal", "signed-in", "when a listed chat has no first message"]
    | readonly ["modal", "signed-in", "after an unavailable return"]
    | readonly ["modal", "signed-in", "without a dialable host"]
    | readonly ["modal", "signed-in", "with a dialable sibling"]
    | readonly ["modal", "signed-in", "with a newer sibling edit"]
  )[],
): void {
  it.each(cases)(
    "resolves a resumed %s opening at its saved deadline while %s (%s)",
    async (surface, status, timing) => {
      const { main, ledger } = await start();
      const destination = { ...target, ...address, chatId: "pending-opening" };
      const actionId = crypto.randomUUID();
      const messageId = crypto.randomUUID();
      const sentAt = 1_000_000;
      const handoff = {
        accountContext: { type: "PERSONAL" as const },
        hostId: target.hostId,
        userId: target.accountId,
        epicId: address.epicId,
        chatId: destination.chatId,
        clientActionId: actionId,
        messageId,
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: false,
        createdAt: sentAt,
      };
      const attachHandoffs = (
        under: DesktopStateTestMain,
        clock: ManualSendsClock,
      ) =>
        UndeliveredSendsTestMain.attach({
          service: under.service,
          folder: under.directory,
          clock,
          fs: new FaultyLandingSendsFs(),
        });
      const sends = await attachHandoffs(main, ledger.clock);
      const renderer = await openRendererBeforeSnapshot(
        main,
        ledger,
        "opening",
        sends,
      );
      const { registerInitialChatHandoff } =
        await import("@/stores/epics/initial-chat-handoff-store");
      expect(registerInitialChatHandoff(handoff)).toBe(true);
      const hostDraftId = "mirrored-modal-opening";
      const deliveries =
        surface === "modal"
          ? [await seedMirroredModalDraft(renderer, hostDraftId)]
          : (() => {
              renderer.composer.useComposerDraftStore
                .getState()
                .replaceDraft(address, MESSAGE_CONTENT, null);
              return renderer.mirror.captureComposerDraftDeliveries(
                address,
                target.hostId,
              ).draftDeliveries;
            })();
      expect(deliveries).toHaveLength(1);
      const hasSiblingEdit = timing === "with a newer sibling edit";
      if (hasSiblingEdit) {
        await openRenderer(main, ledger, "modal-editing-sibling");
        const sibling =
          await import("@/stores/epics/new-conversation-modal-store");
        sibling.useNewConversationModalStore
          .getState()
          .setContent(address.epicId, editedContent);
        sibling.recordNewChatAuthoredEdit(address.epicId);
        await main.flush();
      }
      await main.flush();
      expect(
        renderer.port.trackDesktopChatDraftSend(
          destination,
          messageId,
          deliveries,
          handoff,
        ),
      ).toBe(true);
      await main.flush();
      if (surface === "modal") {
        expect(JSON.parse(savedLandingSends(main.directory))).toMatchObject({
          body: {
            chatSends: [{ drafts: [{ draftId: hostDraftId, target }] }],
          },
        });
      }
      await sends.close();
      await ledger.close();
      await main.quit();

      const restarted = await DesktopStateTestMain.createIn(
        main.directory,
        new DesktopStateTestAuthSession(),
        nodeDesktopStateFs,
      );
      harness.preferences = restarted;
      const reopened = await LandingSendsTestMain.attach(
        restarted.service,
        restarted.directory,
        new ManualSendsClock(),
      );
      harness.retirements = reopened;
      const afterSends = await attachHandoffs(restarted, reopened.clock);
      const reader = await openRendererBeforeSnapshot(
        restarted,
        reopened,
        "after-opening-restart",
        afterSends,
      );
      const { window: recoveryWindow, landing } = await openRecoveryDrafts(
        reopened,
        "after-opening-restart",
      );
      reader.port.installDesktopLandingSends(recoveryWindow.landingSends);
      if (timing === "after an unavailable return") {
        const { landingSends } = recoveryWindow;
        let unavailable = true;
        reader.port.installDesktopLandingSends({
          ...landingSends,
          call(request) {
            if (request.kind === "refuse-chat-draft-send" && unavailable) {
              unavailable = false;
              return {
                kind: "unavailable",
                reason: "main did not receive the call",
              };
            }
            return landingSends.call(request);
          },
        });
      }
      const afterHandoff =
        await import("@/stores/epics/initial-chat-handoff-store");
      await afterHandoff.useInitialChatHandoffStore.persist.rehydrate();
      expect(
        afterHandoff.selectInitialChatHandoff(
          afterHandoff.useInitialChatHandoffStore.getState(),
          handoff,
        ),
      ).toMatchObject({ createdAt: sentAt, messageId });
      const afterModal =
        await import("@/stores/epics/new-conversation-modal-store");
      const emptyList = {
        kind: "snapshot" as const,
        listStamp: null,
        chats: [],
        publicationRedirectRevision: null,
      };
      const late = Promise.withResolvers<ListChatRecordsResponseV116>();
      const readySibling = timing === "with a dialable sibling";
      const refusedReturn = timing === "after an unavailable return";
      const twoWindows = [
        "with a dialable sibling",
        "after an unavailable return",
      ].includes(timing);
      const listed = [
        "when a listed chat has no first message",
        "with a dialable sibling",
      ].includes(timing);
      const list = vi.fn(
        ():
          | ListChatRecordsResponseV116
          | Promise<ListChatRecordsResponseV116> => {
          if (
            timing === "after a slow reply" ||
            timing === "after a transport timeout"
          )
            return late.promise;
          if (!listed) return emptyList;
          return {
            ...emptyList,
            chats: [
              {
                chatId: destination.chatId,
                publicId: null,
                ownerUserId: target.accountId,
                originHostId: target.hostId,
                title: "",
                isTitleEditedByUser: false,
                parentChatId: null,
                parentKind: "none",
                createdAt: sentAt,
                updatedAt: sentAt,
                archived: false,
                archivedAt: null,
                runSettingsSummary: null,
                revision: 1,
                visibility: "private",
                origin: "own",
                docResident: true,
                evicted: false,
                pendingMove: false,
                ownerEpoch: 0,
              },
            ],
          };
        },
      );
      const readReplica = vi.fn(() => ({
        outcome: {
          status: "ok" as const,
          chat: {
            chatId: destination.chatId,
            userId: target.accountId,
            hostId: target.hostId,
            title: "",
            createdAt: sentAt,
            updatedAt: sentAt,
          },
          messages: readySibling ? [{ role: "user", messageId }] : [],
          events: [],
        },
      }));
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {
          "epic.listChatRecords": list,
          "epic.chatReplicaRead": readReplica,
        },
      });
      const host = new HostClient({
        registry: hostRpcRegistry,
        invalidator: createHostQueryInvalidator(new QueryClient()),
        findHostById: () => ({ ...mockLocalHostEntry, hostId: target.hostId }),
        messenger,
      });
      cleanup.push(() => host.dispose());
      host.setRequestContext(
        createRequestContextFixture({
          identity: {
            userId: target.accountId,
            username: target.accountId,
            providerHandle: null,
          },
          origin: "renderer",
        }),
      );
      const client = host.createRequester({
        ...mockLocalHostEntry,
        hostId: target.hostId,
      });
      const { startHeldChatDraftTakes } =
        await import("@/lib/epics/held-chat-draft-takes");
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      cleanup.push(() => vi.useRealTimers());
      vi.setSystemTime(sentAt + 5_000);
      if (status === "unverified") await unverifyOpeningAccount();
      const locks = installFifoTakeLocks();
      cleanup.push(locks.restore);
      if (refusedReturn) {
        list.mockImplementationOnce(() => emptyList);
        list.mockImplementationOnce(() => late.promise);
      }
      const stop = startHeldChatDraftTakes({
        windowStartedAt: Date.now(),
        clientFor: () =>
          ["without a dialable host", "with a dialable sibling"].includes(
            timing,
          )
            ? null
            : client,
      });
      cleanup.push(stop);
      if (twoWindows) {
        cleanup.push(
          startHeldChatDraftTakes({
            windowStartedAt: Date.now(),
            clientFor: () => client,
          }),
        );
      }
      await vi.advanceTimersByTimeAsync(84_999);
      expect(list).not.toHaveBeenCalled();
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toMatchObject([{ actionId, returned: false, resumed: true }]);
      await vi.advanceTimersByTimeAsync(1);
      expect(list).toHaveBeenCalledTimes(
        Number(timing !== "without a dialable host"),
      );
      if (timing === "without a dialable host") {
        await vi.advanceTimersByTimeAsync(999);
        expect(
          reader.port.readDesktopChatDraftTakes(target.accountId),
        ).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
      }
      if (
        ["after a slow reply", "after a transport timeout"].includes(timing)
      ) {
        const delay =
          timing === "after a slow reply" ? 1_200 : UNARY_RESPONSE_TIMEOUT_MS;
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(
          reader.port.readDesktopChatDraftTakes(target.accountId),
        ).toHaveLength(1);
        if (timing === "after a slow reply") late.resolve(emptyList);
        else late.reject(new Error("the response frame timed out"));
        await vi.advanceTimersByTimeAsync(1);
      } else if (refusedReturn) {
        expect(locks.requests).toHaveLength(2);
        expect(
          afterHandoff.selectInitialChatHandoff(
            afterHandoff.useInitialChatHandoffStore.getState(),
            handoff,
          ),
        ).toMatchObject({ messageId });
        expect(
          reader.port.readDesktopChatDraftTakes(target.accountId),
        ).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(list).toHaveBeenCalledTimes(1);
      }
      if (readySibling) await vi.advanceTimersByTimeAsync(1_000);
      expect(readReplica).toHaveBeenCalledTimes(Number(listed));
      await restarted.flush();
      reopened.clock.advance(1_000);
      const verifyRecovery = async (): Promise<void> => {
        if (surface === "modal") {
          const modalDraft =
            afterModal.useNewConversationModalStore.getState()
              .draftPatchesByEpicId[address.epicId];
          if (hasSiblingEdit) {
            expect(modalDraft).toMatchObject({
              content: editedContent,
              ownerHostId: target.hostId,
              hostRevision: 0,
            });
            expect(typeof modalDraft?.draftId).toBe("string");
            expect(modalDraft?.draftId).not.toBe(hostDraftId);
          } else expect(modalDraft?.content).toBeUndefined();
          const recoveryId = chatRecoveryDraftId(actionId);
          const { listDraftInventory } =
            await import("@/lib/drafts/draft-inventory");
          await vi.waitFor(async () => {
            await reopened.disk.flush();
            await restarted.flush();
            const drafts = recoveryWindow.firstSnapshot().landingDrafts;
            expect(drafts).toMatchObject(
              readySibling
                ? []
                : [
                    {
                      id: recoveryId,
                      closed: true,
                      content: {
                        content: [
                          MESSAGE_CONTENT.content?.[0],
                          expect.anything(),
                        ],
                      },
                    },
                  ],
            );
            const inventory = listDraftInventory({
              scope: { surface: "landing", activeDraftId: null },
              filter: "all",
              landing: landing.useLandingDraftStore.getState().drafts,
              composer: {},
              newChat:
                afterModal.useNewConversationModalStore.getState()
                  .draftPatchesByEpicId,
              openChatDraftKeys: new Set(),
              liveSessionHostIds: new Set([target.hostId]),
            }).map(({ id, kind }) => ({ id, kind }));
            expect(inventory).toHaveLength(
              Number(!readySibling) + Number(hasSiblingEdit),
            );
            if (!readySibling)
              expect(inventory).toContainEqual({
                id: recoveryId,
                kind: "landing",
              });
            if (hasSiblingEdit)
              expect(inventory).toContainEqual({
                id: modalDraft?.draftId,
                kind: "new-chat",
              });
            expect(reopened.view().deliveries).toMatchObject([
              { draftId: hostDraftId, deleteTarget: target },
            ]);
            expect(
              JSON.parse(savedLandingSends(restarted.directory)),
            ).toMatchObject({ body: { chatSends: [] } });
          });
          await confirmModalDraftDelete(
            reopened,
            { messenger, client },
            hostDraftId,
            status,
          );
          if (hasSiblingEdit) {
            stop();
            await afterSends.close();
            await reopened.close();
            await restarted.quit();
            const nextMain = await DesktopStateTestMain.createIn(
              restarted.directory,
              new DesktopStateTestAuthSession(),
              nodeDesktopStateFs,
            );
            harness.preferences = nextMain;
            const nextLedger = await LandingSendsTestMain.attach(
              nextMain.service,
              nextMain.directory,
              new ManualSendsClock(),
            );
            harness.retirements = nextLedger;
            const next = await openRenderer(
              nextMain,
              nextLedger,
              "after-opening-restart",
            );
            const { landing: nextLanding } = await openRecoveryDrafts(
              nextLedger,
              "after-opening-restart",
            );
            const recovered = nextLanding.useLandingDraftStore
              .getState()
              .drafts.find(({ id }) => id === recoveryId);
            if (recovered === undefined)
              throw new Error("expected the saved recovery draft");
            const upsert = vi.fn(
              ({
                draft,
              }: {
                readonly draft: DraftWrite;
              }): DraftsUpsertResponse => ({
                draft: {
                  ...draft,
                  revision: 1,
                  ownerHostId: target.hostId,
                  origin: "own",
                  supersedes: null,
                  adoption: { state: "adopted", hostId: target.hostId },
                  publication: {
                    status: "unpublished",
                    lastPublishedAt: null,
                    publishedRevision: null,
                    halted: null,
                  },
                },
              }),
            );
            const storeId = next.checkedLandingHost(target.hostId);
            messenger.setHandlerAtVersion(
              "drafts.list",
              DRAFT_LIST_OPTIONS.callerVersion,
              () => ({
                storeId,
                drafts: [],
                tombstones: [],
                snapshotSeq: 0,
              }),
            );
            messenger.setHandlerAtVersion(
              "drafts.upsert",
              RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
              upsert,
            );
            messenger.setHandlerAtVersion(
              "drafts.upsert",
              { major: 2, minor: 1 },
              upsert,
            );
            next.mirror.bindLandingAdoptionHost(target.hostId);
            next.mirror.acquireDraftMirrorSession({
              hostId: target.hostId,
              streamClient: fakeDraftStreamClient(),
              timing: undefined,
              client,
            });
            cleanup.push(() =>
              next.mirror.releaseDraftMirrorSession(target.hostId),
            );
            await vi.waitFor(() => {
              // The sibling's unsaved dialog goes out too, though it is not open.
              expect(
                upsert.mock.calls.map(([{ draft }]) => draft),
              ).toMatchObject([
                {
                  draftId: recoveryId,
                  kind: "landing",
                  portable: { content: recovered.content },
                },
                {
                  draftId: modalDraft?.draftId,
                  kind: "new-chat",
                  portable: { content: editedContent },
                },
              ]);
            });
            return;
          }
        } else {
          expect(
            reader.composer.readComposerDraftSnapshot(address).content,
          ).toEqual(MESSAGE_CONTENT);
        }
        expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual(
          [],
        );
        expect(reader.session.sent).toEqual([]);
        if (!readySibling)
          expect(
            afterHandoff.selectInitialChatHandoff(
              afterHandoff.useInitialChatHandoffStore.getState(),
              handoff,
            ),
          ).toBeNull();
        await afterSends.close();
      };
      await verifyRecovery();
    },
  );
}

function registerResumedQueueEdits(
  cases: readonly (
    | readonly ["save", "previous prompt"]
    | readonly ["save", "previous prompt before the deadline"]
    | readonly ["save", "a differing transcript message"]
    | readonly ["save", "removed item that originally had an inline image"]
    | readonly ["save", "same text after a settings-only edit"]
    | readonly ["save", "same text in a different queue item"]
    | readonly ["save", "removed item"]
    | readonly ["save", "edited prompt"]
    | readonly ["steer", "previous prompt"]
    | readonly ["steer", "removed item"]
    | readonly ["steer", "edited prompt"]
    | readonly ["steer", "removed item in a windowed transcript"]
    | readonly ["steer", "previous prompt in a windowed transcript"]
  )[],
): void {
  it.each(cases)(
    "settles a queue %s saved before restart when the live queue shows the %s",
    async (intent, outcome) => {
      const { main, ledger, renderer } = await start();
      await renderer.mirror.applyIncomingDraftDocument(
        mirroredDraft({
          draftId: "mirrored-queue-edit",
          kind: "chat-composer",
          chatId: address.chatId,
          content: editedContent,
        }),
      );
      const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
      if (draftId === null) throw new Error("expected the edited draft");
      await main.flush();
      const removedInline =
        outcome === "removed item that originally had an inline image";
      const unchangedText =
        outcome === "same text after a settings-only edit" ||
        outcome === "same text in a different queue item";
      const queueBeforeEdit = (): ChatQueueState => {
        let original: JsonContent = unchangedText
          ? editedContent
          : MESSAGE_CONTENT;
        if (removedInline) {
          original = {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Original queued text" },
                  {
                    type: "imageAttachment",
                    attrs: { mimeType: "image/png", b64content: "AA==" },
                  },
                ],
              },
            ],
          };
        }
        const originalQueue = queueWithPrompt(original);
        return outcome === "same text after a settings-only edit"
          ? {
              ...originalQueue,
              items: originalQueue.items.map((item) =>
                item.kind === "prompt"
                  ? {
                      ...item,
                      settings: { ...item.settings, reasoningEffort: "medium" },
                    }
                  : item,
              ),
            }
          : originalQueue;
      };
      const actionId = submitTrackedQueueEdit(
        renderer,
        queueBeforeEdit(),
        intent,
      );
      await main.flush();
      expect(JSON.parse(savedLandingSends(main.directory))).toMatchObject({
        body: { chatSends: [{ drafts: [{ draftId, target }] }] },
      });
      await ledger.close();
      await main.quit();

      const restarted = await DesktopStateTestMain.createIn(
        main.directory,
        new DesktopStateTestAuthSession(),
        nodeDesktopStateFs,
      );
      harness.preferences = restarted;
      const reopened = await LandingSendsTestMain.attach(
        restarted.service,
        restarted.directory,
        new ManualSendsClock(),
      );
      harness.retirements = reopened;
      const reader = await openRendererBeforeSnapshot(
        restarted,
        reopened,
        "edit-after-restart",
        null,
      );
      const resumedTakes = reader.port.readDesktopChatDraftTakes(
        target.accountId,
      );
      expect(resumedTakes).toMatchObject([
        {
          actionId,
          queueEdit: true,
          returned: false,
          resumed: true,
        },
      ]);
      if (removedInline || unchangedText)
        expect(resumedTakes?.[0]?.queueEditProof).toEqual({
          messageId: "queued-message",
        });
      const beforeDeadline = outcome === "previous prompt before the deadline";
      const deadline = reopened.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      cleanup.push(() => vi.useRealTimers());
      vi.setSystemTime(beforeDeadline ? deadline - 1 : deadline);
      const callbacks = reader.session.callbacks();
      callbacks.onQueueChanged({
        ...base,
        kind: "queueChanged",
        queue: { status: "idle", items: [] },
      });
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toHaveLength(1);

      const showWindowedEvidence = (): void => {
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(
          windowedProofSnapshot({
            rowCount: 1,
            tailFromOrdinal: 0,
            tailMessages: [unrelatedTailMessage],
            queue:
              outcome === "previous prompt in a windowed transcript"
                ? queueWithPrompt(MESSAGE_CONTENT)
                : { status: "idle", items: [] },
          }),
        );
        expect(
          reader.port.readDesktopChatDraftTakes(target.accountId),
        ).toHaveLength(1);
        if (outcome === "previous prompt in a windowed transcript") {
          const queue = queueWithPrompt(MESSAGE_CONTENT);
          const prompt = queue.items[0];
          if (prompt.kind !== "prompt")
            throw new Error("expected the queued prompt");
          callbacks.onQueueChanged({
            ...base,
            kind: "queueChanged",
            queue: {
              ...queue,
              items: [
                prompt,
                {
                  ...prompt,
                  queueItemId: "other-queued-item",
                  messageId: "other-queued-message",
                },
              ],
            },
          });
        }
        callbacks.onSkeletonChunk({
          ...base,
          kind: "skeletonChunk",
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            isFinal: true,
            entries: [
              {
                rowId: unrelatedTailMessage.messageId,
                createdAt: unrelatedTailMessage.timestamp,
                role: "user",
                byteLength: 64,
                bodyDigest: "1",
              },
            ],
          },
        });
      };
      const showLegacyEvidence = (): void => {
        const recorded = outcome === "a differing transcript message";
        const queue: ChatQueueState =
          outcome === "removed item" || removedInline || recorded
            ? { status: "idle", items: [] }
            : queueWithPrompt(
                outcome === "edited prompt" || unchangedText
                  ? editedContent
                  : MESSAGE_CONTENT,
              );
        reader.chat.emitLegacySnapshot(
          recorded
            ? {
                ...callbacks,
                onSnapshot(frame) {
                  callbacks.onSnapshot({
                    ...frame,
                    snapshot: {
                      ...frame.snapshot,
                      chat: {
                        ...frame.snapshot.chat,
                        messages: [
                          {
                            ...unrelatedTailMessage,
                            messageId: "queued-message",
                          },
                        ],
                      },
                    },
                  });
                },
              }
            : callbacks,
          identity,
          {
            pendingFallback: undefined,
            pendingReturn: undefined,
            queue:
              outcome === "same text in a different queue item"
                ? {
                    ...queue,
                    items: queue.items.map((item) => ({
                      ...item,
                      queueItemId: "unrelated-item",
                      messageId: "unrelated-message",
                    })),
                  }
                : queue,
          },
        );
      };
      if (
        outcome === "removed item in a windowed transcript" ||
        outcome === "previous prompt in a windowed transcript"
      ) {
        showWindowedEvidence();
      } else {
        showLegacyEvidence();
      }
      if (beforeDeadline) {
        expect(
          reader.port.readDesktopChatDraftTakes(target.accountId),
        ).toHaveLength(1);
        expect(
          reader.composer.readComposerDraftSnapshot(address).draftId,
        ).toBeNull();
        expect(reopened.view().deliveries).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
      }
      await restarted.flush();
      reopened.clock.advance(1_000);
      expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual(
        [],
      );
      expect(reopened.view().deliveries).toMatchObject([
        { draftId, deleteTarget: target },
      ]);
      const replacement = reader.composer.readComposerDraftSnapshot(address);
      if (
        outcome === "edited prompt" ||
        outcome === "same text after a settings-only edit"
      )
        expect(replacement.draftId).toBeNull();
      else {
        expect(replacement.content).toEqual(editedContent);
        expect(replacement.draftId).not.toBe(draftId);
      }
      expect(reader.session.sent).toEqual([]);
      if (outcome === "previous prompt") {
        expect(
          JSON.parse(savedLandingSends(restarted.directory)),
        ).toMatchObject({ body: { chatSends: [] } });
        const opened = await openRenderer(
          restarted,
          reopened,
          "opened-after-queue-return",
        );
        expect(
          opened.composer.readComposerDraftSnapshot(address),
        ).toMatchObject({
          draftId: replacement.draftId,
          content: editedContent,
        });
        expect(
          Object.values(
            opened.composer.useComposerDraftStore.getState().drafts,
          ),
        ).toHaveLength(1);
      }
    },
  );
}

function registerSuccessorDeliveries(
  cases: readonly (
    | "retires the successor after restart"
    | "replays delivery after a failed ledger write"
    | "keeps a third unsent edit"
    | "keeps a saved owner across Clear and restart"
    | "preserves the saved owner through an unread preferences file"
    | "keeps a saved owner across repeated Clears with an unread send ledger"
    | "keeps the dispatch route while the owner ACK is delayed across Clear"
  )[],
): void {
  it.each(cases)(
    "when a second send confirms after the original version, %s",
    async (outcome) => {
      const { main, ledger, renderer: first } = await start();
      first.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, MESSAGE_CONTENT, null);
      const { draftId } = first.composer.readComposerDraftSnapshot(address);
      if (draftId === null) throw new Error("expected shared draft");
      await main.flush();

      const firstId = dispatchCaptured(first);
      await main.flush();
      const second = await openRenderer(main, ledger, "w2");
      second.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, editedContent, null);
      second.composer.recordComposerAuthoredEdit(address);
      await main.flush();
      const before = await openRenderer(main, ledger, "w3");
      const successor = readSuccessor(before, draftId);
      const owner = "successor-owner";
      const lateAck =
        outcome ===
        "keeps the dispatch route while the owner ACK is delayed across Clear";
      const releaseAck = lateAck
        ? await beginSuccessorUpsert(
            before,
            successor.draftId,
            owner,
            undefined,
          )
        : null;
      if (!lateAck)
        before.composer.composerDraftRememberSynced(
          successor.draftId,
          1,
          successor.generation,
          { ownerHostId: owner },
        );
      await main.flush();
      const secondSend = before.session.handle.store.getState().sendMessage({
        content: sendable(editedContent),
        sender: { type: "user", userId: target.accountId },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: editedContent,
          browserAnnotations: [],
          ...before.mirror.captureComposerDraftDeliveries(
            address,
            target.hostId,
          ),
        },
      });
      if (secondSend === null) throw new Error("expected second send");
      const confirm = (window: Renderer, messageId: string, revision: number) =>
        window.session.callbacks().onMessageDeliveryChanged({
          ...base,
          kind: "messageDeliveryChanged",
          delivery: {
            messageId,
            revision,
            state: {
              phase: "started",
              turnId: "turn",
              assistantMessageId: "assistant-message",
            },
            worktreeIntent: null,
          },
        });
      if (outcome === "replays delivery after a failed ledger write") {
        ledger.fs.failNext = "write";
      }
      confirm(first, firstId, 1);
      const unsent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "third edit" }],
          },
        ],
      };
      if (outcome === "keeps a third unsent edit") {
        const third = await openRenderer(main, ledger, "third-edit");
        third.composer.useComposerDraftStore
          .getState()
          .replaceDraft(address, unsent, null);
        third.composer.recordComposerAuthoredEdit(address);
      }
      await main.flush();
      let active = ledger;
      let observer = second;
      const unreadLedger =
        outcome ===
        "keeps a saved owner across repeated Clears with an unread send ledger";
      const savedOwnerClears = [
        "keeps a saved owner across Clear and restart",
        "keeps a saved owner across repeated Clears with an unread send ledger",
      ];
      let activeMain = main;
      if (savedOwnerClears.includes(outcome) || lateAck) {
        if (unreadLedger)
          await clearWithUnreadSendLedger(main, ledger, "sibling-clear");
        else await main.service.clear({ requestId: "sibling-clear" });
        expect(main.service.mirroredDraftOwner(successor.draftId)).toBeNull();
      }
      if (
        [...savedOwnerClears, "retires the successor after restart"].includes(
          outcome,
        )
      ) {
        ({ activeMain, active, observer } = await reopenSuccessorObserver(
          main,
          ledger,
          unreadLedger,
          "mounted",
        ));
      }
      if (
        outcome ===
        "preserves the saved owner through an unread preferences file"
      ) {
        ({ activeMain, active, observer } = await reopenWithUnreadOwner(
          main,
          ledger,
        ));
      }
      confirm(observer, secondSend.messageId, 2);
      await releaseAck?.();
      expect(
        observer.session.handle.store.getState().messageDelivery?.messageId,
      ).toBe(secondSend.messageId);
      await activeMain.flush();
      expect(active.view().deliveries).toMatchObject([
        { draftId, deleteTarget: target },
        {
          draftId: successor.draftId,
          deleteTarget: { ...target, hostId: owner },
        },
      ]);
      const after = await openRenderer(activeMain, active, "w4");
      const reopened = after.composer.readComposerDraftSnapshot(address);
      if (outcome === "keeps a third unsent edit") {
        expect(reopened.content).toEqual(unsent);
        expect(reopened.draftId).not.toBe(successor.draftId);
      } else {
        expect(reopened.draftId).toBeNull();
      }
    },
  );
}

/**
 * A desktop message that waits for its sandbox, with its task's New bot box
 * emptied by the handoff, ready to be returned. `record` is the line's writer.
 * The box is closed until a test binds it to a computer.
 */
async function waitingSandboxSend() {
  return waitingSandboxSendWithFolders("none");
}

/** {@link waitingSandboxSend} of a draft whose folders the person may have set aside. */
async function waitingSandboxSendWithFolders(folders: "none" | "set-aside") {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
  });
  cleanup.push(() => void sends.close());
  // Wraps the window's bridge, so it goes in before the window opens.
  const notices = holdComposerProjections(main, "returned-line");
  cleanup.push(() => notices.release());
  const renderer = await openRendererBeforeSnapshot(
    main,
    ledger,
    "returned-line",
    sends,
  );
  const seeded = await seedMirroredModalDraft(renderer, "sandbox-modal");
  const draft =
    folders === "set-aside" ? await setModalFoldersAside(seeded) : seeded;
  await main.flush();
  const sendId = crypto.randomUUID();
  const draftDeliveries = [{ ...draft, sandboxSendId: sendId }];
  expect(
    renderer.port.reserveDesktopSandboxDraft(
      sendId,
      address.epicId,
      target.accountId,
      draftDeliveries,
    ),
  ).toBe(true);
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: sendId,
      userId: target.accountId,
      epicId: address.epicId,
      request: { kind: "chat", parentId: null, placement: null },
      draftDeliveries,
    }),
  );
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const newBot = modal.useNewConversationModalStore;
  newBot.getState().clearDraft(address.epicId, null);
  await main.flush();
  const { window } = await openRecoveryDrafts(ledger, "returned-line");
  renderer.port.installDesktopLandingSends(window.landingSends);
  cleanup.push(installFifoTakeLocks().restore);
  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const owner = holdPendingSandboxSendOwnership(sendId);
  cleanup.push(owner.release);
  await owner.ready;

  const lines: Array<{
    readonly returned: ReturnedPendingSandboxSend;
    readonly stillPending: boolean;
  }> = [];
  const firstLine = Promise.withResolvers<void>();
  const record = (returned: ReturnedPendingSandboxSend): void => {
    lines.push({
      returned,
      stillPending: Object.hasOwn(
        usePendingSandboxSendStore.getState().sends,
        sendId,
      ),
    });
    firstLine.resolve();
  };
  return {
    main,
    ledger,
    renderer,
    notices,
    sendId,
    newBot,
    record,
    lines,
    firstLine: firstLine.promise,
    returns: await import("@/lib/sandboxes/pending-sandbox-send"),
  };
}

export {
  harness,
  alignRendererLaunchTime,
  openRenderer,
  start,
  editedContent,
  cleanup,
  beginSuccessorUpsert,
  hostDeleteConfirmed,
  registerResumedOpenings,
  registerResumedQueueEdits,
  openRendererBeforeSnapshot,
  installFifoTakeLocks,
  mirroredDraft,
  seedMirroredModalDraft,
  openRecoveryDrafts,
  waitingSandboxSend,
  waitingSandboxSendWithFolders,
  dispatchSandboxFallback,
  dispatchTaskChatForReturn,
  windowedProofSnapshot,
  unrelatedTailMessage,
  registerSuccessorDeliveries,
  readSuccessor,
  queueWithPrompt,
  submitTrackedQueueEdit,
  startWindowedQueueEdit,
  reopenSuccessorObserver,
  reconnectWithQueue,
};
