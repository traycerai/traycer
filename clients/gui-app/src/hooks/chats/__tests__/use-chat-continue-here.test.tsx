import { worktreeIntentStagingKey } from "@/lib/persist/keys";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { PRESTART_SETTINGS } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { writeTransferDraft } from "@/lib/drafts/__tests__/chat-transfer-draft.fixture";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import {
  onTestFinished,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  HostClient,
  HostRequestDispatchOptions,
} from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  ChatContinueHereRequest,
  ChatContinueHereResponse,
} from "@traycer/protocol/host/chat-serving/index";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ListCloudChatsResponseV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  useChatMove,
  type ChatMoveRefusal,
} from "@/hooks/chats/use-chat-continue-here";
import type { HostRpcRegistry } from "@/lib/host";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  clearChatLiveMove,
  endPendingChatMove,
  endPendingChatMoveOnHost,
  failChatLiveMove,
  getChatLiveMove,
  readNumberedChatMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  isChatContinuingOnItsHost,
  noteHostListRead,
} from "@/lib/chats/chat-continuing-on-host";
import {
  relocateMovedChatsInCanvas,
  resolveMovedChatOwnerHostId,
} from "@/lib/chats/chat-tab-ownership";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  cacheChatSession,
  createFixtureChatSession,
  holdsCachedChatSession,
} from "@/lib/registries/__tests__/cached-chat-session-fixture";
import {
  __getChatSessionRegistryForTests,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  getOpenEpicRegistry,
  releaseOpenEpicSession,
} from "@/lib/registries/epic-session-registry";
import { createSingleTileCanvas } from "@/stores/epics/canvas/actions";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  listedChatRecord,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  clearNewTaskBots,
  noteNewTaskBot,
} from "@/lib/bots-in-tasks/new-task-bot";
import { createChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { userMessage } from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { chatMoveClient, MOVED_STAY } from "./chat-move-hosts-fixture";

/**
 * One press of Move, end to end through the real mutation: what the answer or
 * error opens, refreshes, keeps and says. The picked host is handed in; which
 * hosts can be picked is `use-chat-move-destinations`' to say. The stubs are
 * the host client, the tile navigation and the toasts.
 */

const SOURCE_HOST_ID = "host-source";
const TARGET_HOST_ID = "host-target";
const MOVED_TO_HOST_ID = "host-elsewhere";
const VIEWER_ID = "viewer-1";
const OPERATION_ID = "5f0b1d1e-5c3a-4a55-9b52-2f1e0c9a7d11";
const SOURCE_STAGING_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: SOURCE_HOST_ID,
  epicId: "epic-1",
  ownerKind: "chat",
  ownerId: "chat-1",
};
const TARGET_STAGING_KEY: WorktreeStagingKey = {
  ...SOURCE_STAGING_KEY,
  hostId: TARGET_HOST_ID,
};

const harness = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  clientHostIds: [] as Array<string | null>,
  openTile: vi.fn<(intent: TileOpenIntent) => null>(),
  toast: vi.fn(),
  toastFromHostError: vi.fn(),
  closed: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: harness.toast }));

vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: harness.toastFromHostError,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    harness.clientHostIds.push(hostId);
    return harness.client;
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: harness.openTile }),
}));

interface ChatMove {
  readonly moving: boolean;
  readonly rejectedFolders: boolean;
  readonly move: () => void;
  readonly refusal: ChatMoveRefusal | null;
}

let queryClient = new QueryClient();

const TARGET = hostScopeOptionFixture({
  hostId: TARGET_HOST_ID,
  name: "This Mac",
});

function refusalWords(refusal: ChatMoveRefusal): string {
  return refusal;
}

function rpcError(code: HostRpcError["code"]): HostRpcError {
  return new HostRpcError({
    code,
    message: "refused",
    requestId: "req-1",
    method: "chat.continueHere",
    fatalDetails: null,
  });
}

function clientAnswering(
  answer: ChatContinueHereResponse,
): HostClient<HostRpcRegistry> {
  return chatMoveClient(() => Promise.resolve(answer));
}

function clientFailing(error: HostRpcError): HostClient<HostRpcRegistry> {
  return chatMoveClient(() => Promise.reject(error));
}

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function useMoveToTarget(worktreeIntent: WorktreeIntent | undefined): ChatMove {
  return useChatMove({
    worktreeIntent,
    sourceTileInstanceId: "moving-tile",
    epicId: "epic-1",
    chatId: "chat-1",
    sourceHostId: SOURCE_HOST_ID,
    name: "Agent",
    target: TARGET,
    refusalMessage: refusalWords,
    onClose: harness.closed,
  });
}

function renderMove(): RenderHookResult<ChatMove, undefined> {
  return renderHook(() => useMoveToTarget(undefined), { wrapper });
}

/** Presses Move and waits for the dialog to be closed or told why not. */
async function pressIn(
  view: RenderHookResult<ChatMove, undefined>,
  client: HostClient<HostRpcRegistry>,
): Promise<void> {
  harness.client = client;
  view.rerender();
  harness.closed.mockClear();
  act(() => {
    view.result.current.move();
  });
  await waitFor(() => {
    expect(harness.closed).toHaveBeenCalled();
  });
}

async function pressContinue(answer: ChatContinueHereResponse): Promise<void> {
  await pressIn(renderMove(), clientAnswering(answer));
}

beforeEach(() => {
  harness.openTile.mockReset();
  harness.toast.mockReset();
  harness.toastFromHostError.mockReset();
  harness.closed.mockReset();
  harness.client = null;
  harness.clientHostIds.length = 0;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useWorktreeIntentStagingStore.getState().resetForTests();
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useWorktreeIntentStagingStore.getState().resetForTests();
  resetChatLiveMovesForTests();
  __getChatSessionRegistryForTests().disposeAll();
});

function newWorktree(name: string): WorktreeIntent {
  return {
    entries: [
      {
        kind: "worktree",
        workspacePath: "/work/app",
        repoIdentifier: { owner: "acme", repo: "app" },
        isPrimary: true,
        scripts: null,
        branch: { type: "existing", name },
      },
    ],
  };
}

describe("a move in flight", () => {
  const destination = {
    hostId: TARGET_HOST_ID,
    epicId: "epic-1",
    chatId: "chat-1",
  };

  function heldReply(): PromiseWithResolvers<ChatContinueHereResponse> {
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    harness.client = chatMoveClient(() => reply.promise);
    return reply;
  }

  function watchRetry(
    address: typeof destination,
    retryFromUser: () => void,
  ): void {
    const handle = getChatSessionRegistry().peek(
      address.epicId,
      address.chatId,
      address.hostId,
    );
    if (handle === null) throw new Error("expected a cached session");
    handle.store.setState({ retryFromUser });
  }

  const accepted: ChatContinueHereResponse = {
    kind: "accepted",
    operationId: OPERATION_ID,
    ownerHostId: TARGET_HOST_ID,
    ...MOVED_STAY,
  };
  const selectedFolder: WorktreeIntent = {
    entries: [
      {
        kind: "local",
        workspacePath: "/work/app",
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };

  function sendOnDestination(fixture: {
    readonly createLegacyChatSessionHarness: typeof createLegacyChatSessionHarness;
    readonly emitLegacySnapshot: typeof emitLegacySnapshot;
  }) {
    const identity = {
      ...destination,
      snapshotHostId: TARGET_HOST_ID,
      userId: VIEWER_ID,
    };
    const session = fixture.createLegacyChatSessionHarness(identity);
    onTestFinished(() => session.handle.dispose());
    fixture.emitLegacySnapshot(session.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
      ],
    };
    session.handle.store.getState().sendMessage({
      content: sendable(content),
      sender: { type: "user", userId: VIEWER_ID },
      settings: PRESTART_SETTINGS,
      attachments: buildAttachmentsFromJSONContent(content),
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: [] },
    });
    const frame = session.sent.at(-1);
    if (frame?.kind !== "send") throw new Error("Expected a send frame");
    return frame;
  }

  const currentWindow = { createLegacyChatSessionHarness, emitLegacySnapshot };

  it.each([
    ["an explicit Local choice", selectedFolder],
    ["no supplied folder choice", undefined],
  ] as const)(
    "clears only the previous destination pick before a delayed answer with %s",
    async (_label, worktreeIntent) => {
      const staging = useWorktreeIntentStagingStore.getState();
      const sourceStage = newWorktree("source-only");
      const otherChatKey: WorktreeStagingKey = {
        ...TARGET_STAGING_KEY,
        ownerId: "sibling-chat",
      };
      const otherChatStage = newWorktree("sibling-only");
      staging.stageIntent(TARGET_STAGING_KEY, newWorktree("prior-stay"));
      staging.stageIntent(SOURCE_STAGING_KEY, sourceStage);
      staging.stageIntent(otherChatKey, otherChatStage);

      const reply = Promise.withResolvers<ChatContinueHereResponse>();
      const request = vi.fn(() => reply.promise);
      harness.client = Object.assign(chatMoveClient(request), {
        requestWithSignalRequiringHostMethodVersion: request,
      });
      const view = renderHook(() => useMoveToTarget(worktreeIntent), {
        wrapper,
      });
      act(() => view.result.current.move());
      await waitFor(() => expect(request).toHaveBeenCalledOnce());
      expect(sendOnDestination(currentWindow).worktreeIntent).toBeNull();
      expect(readStagedWorktreeIntent(SOURCE_STAGING_KEY)).toEqual(sourceStage);
      expect(readStagedWorktreeIntent(otherChatKey)).toEqual(otherChatStage);
      const fresh = newWorktree("chosen-after-arrival");
      staging.stageIntent(TARGET_STAGING_KEY, fresh);
      reply.resolve({ ...accepted, kind: "ready" });
      await waitFor(() => expect(harness.closed).toHaveBeenCalledOnce());
      expect(sendOnDestination(currentWindow).worktreeIntent).toEqual(fresh);
    },
  );

  function bindStaging() {
    const name = worktreeIntentStagingKey(VIEWER_ID);
    const account = { accountId: VIEWER_ID, legacyEmail: null };
    const first = useWorktreeIntentStagingStore;
    bindAccountPreferences(account);
    first.persist.setOptions({ name });
    onTestFinished(() => {
      bindAccountPreferences(null);
      first.persist.setOptions({ name: worktreeIntentStagingKey(null) });
      localStorage.removeItem(name);
    });
    return { name, account, first };
  }

  async function reloadTaskOnFirstComputer(
    rowKind: "fenced" | "held" | "missing",
    ownerUserId: string,
  ): Promise<void> {
    const { epicId, chatId } = destination;
    resetChatLiveMovesForTests();
    queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const handle = openStoreForTestAtHost(
      {
        epicId,
        userId: VIEWER_ID,
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      TARGET_HOST_ID,
    );
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(epicId, () => handle);
    onTestFinished(() => {
      registry.disposeAll();
    });
    const old = {
      ...listedChatRecord({
        chatId,
        ownerUserId,
        originHostId: TARGET_HOST_ID,
        title: "Bot",
        parentChatId: null,
        docResident: false,
      }),
      visibility: "task" as const,
      origin: "own" as const,
      chatKind: "bot" as const,
      parentKind: "unconfirmed" as const,
      starterUserId: VIEWER_ID,
      revision: 3,
      evicted: false,
      ownerEpoch: 0,
      pendingMove: false,
      runSettingsSummary: null,
    };
    const state = handle.store.getState();
    state.applyChatRecordSnapshot({
      rows: rowKind === "fenced" ? [old] : [],
      issuedAtSeq: null,
      refsIssuedAtSeq: null,
      evictionRequestedAt: null,
      kept: [],
      ended: [],
      askedForViewer: VIEWER_ID,
      revision: null,
      supported: true,
      answerSequence: 1,
      publicIdStated: true,
    });
    if (rowKind === "held")
      state.applyChatRecordRefs([old], null, true, VIEWER_ID);
    await handle.flush();
    const after = handle.store.getState();
    expect(after.chats.byId[chatId]?.hostId).toBe(
      rowKind === "fenced" ? TARGET_HOST_ID : undefined,
    );
    if (rowKind !== "missing")
      expect(Object.values(after.chatRecordRefs.byKey)).toEqual([
        expect.objectContaining({ hostId: TARGET_HOST_ID, ownerEpoch: 0 }),
      ]);
  }

  it.each(["fenced", "held", "missing"] as const)(
    "uses Local on return after a reload with a %s record on the first computer",
    async (record) => {
      // The return trip goes to the fixture's target, so the outbound trip starts there.
      const { epicId, chatId } = destination;
      const ownerUserId = record === "held" ? VIEWER_ID : "env_team";
      const previous = useAuthStore.getState().contextMetadata;
      useAuthStore.setState({
        contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
      });
      onTestFinished(() =>
        useAuthStore.setState({ contextMetadata: previous }),
      );
      const { first } = bindStaging();
      const oldStage: WorktreeIntent = {
        entries: [
          {
            workspacePath: "/work/app",
            isPrimary: true,
            repoIdentifier: null,
            kind: "worktree",
            scripts: null,
            branch: {
              type: "new",
              name: "prior-branch",
              source: "main",
              carryUncommittedChanges: false,
            },
          },
        ],
      };
      first.getState().stageIntent(TARGET_STAGING_KEY, oldStage);
      const address = { epicId, chatId };
      writeTransferDraft(address, "keep this text");
      const draftBefore = readComposerDraftSnapshot(address);
      expect(JSON.stringify(draftBefore.content)).toContain("keep this text");
      const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, "Epic");
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: chatId,
        instanceId: "original",
        type: "chat",
        name: "Agent",
        hostId: TARGET_HOST_ID,
        ownerUserId,
      });
      const openChat = () =>
        Object.values(
          useEpicCanvasStore.getState().canvasByTabId[tabId]
            ?.tilesByInstanceId ?? {},
        ).find((tile) => tile?.id === chatId);
      const away = hostScopeOptionFixture({
        hostId: SOURCE_HOST_ID,
        name: "Other computer",
      });
      harness.client = clientAnswering({
        ...accepted,
        kind: "ready",
        ownerHostId: SOURCE_HOST_ID,
        ownerUserId,
      });
      const outbound = renderHook(
        () =>
          useChatMove({
            epicId,
            chatId,
            sourceHostId: TARGET_HOST_ID,
            sourceTileInstanceId: "original",
            name: "Agent",
            target: away,
            worktreeIntent: undefined,
            refusalMessage: refusalWords,
            onClose: harness.closed,
          }),
        { wrapper },
      );
      act(() => outbound.result.current.move());
      await waitFor(() => expect(openChat()?.hostId).toBe(SOURCE_HOST_ID));
      outbound.unmount();
      await reloadTaskOnFirstComputer(record, ownerUserId);
      await first.persist.rehydrate();
      expect(readStagedWorktreeIntent(TARGET_STAGING_KEY)).toEqual(oldStage);
      const returned = {
        ...accepted,
        kind: "ready" as const,
        ownerUserId,
        ownerEpoch: 2,
      };
      harness.client = Object.assign(clientAnswering(returned), {
        requestWithSignalRequiringHostMethodVersion: () =>
          Promise.resolve(returned),
      });
      const back = renderHook(() => useMoveToTarget(selectedFolder), {
        wrapper,
      });
      act(() => back.result.current.move());
      await waitFor(() => expect(openChat()?.hostId).toBe(TARGET_HOST_ID));
      expect(readComposerDraftSnapshot(address)).toEqual(draftBefore);
      expect(sendOnDestination(currentWindow).worktreeIntent).toBeNull();
    },
  );

  it("persists the press for a second window and a reload before the answer", async () => {
    const { name, account, first } = bindStaging();
    const prior = newWorktree("prior");
    first.getState().stageIntent(TARGET_STAGING_KEY, prior);
    vi.resetModules();
    const second =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const preferences = await import("@/lib/persist/preference-storage");
    const otherSession =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    preferences.bindAccountPreferences(account);
    onTestFinished(() => preferences.bindAccountPreferences(null));
    const other = second.useWorktreeIntentStagingStore;
    expect(other).not.toBe(first);
    other.persist.setOptions({ name });
    await other.persist.rehydrate();
    expect(second.readStagedWorktreeIntent(TARGET_STAGING_KEY)).toEqual(prior);

    const reply = heldReply();
    const view = renderMove();
    act(() => view.result.current.move());
    await other.persist.rehydrate();
    await first.persist.rehydrate();
    expect(sendOnDestination(otherSession).worktreeIntent).toBeNull();
    expect(sendOnDestination(currentWindow).worktreeIntent).toBeNull();
    reply.resolve(accepted);
    await waitFor(() => expect(harness.closed).toHaveBeenCalledOnce());
  });

  it("leaves a rejected folder choice open for correction before handover", async () => {
    const staged = newWorktree("earlier-stay");
    useWorktreeIntentStagingStore
      .getState()
      .stageIntent(TARGET_STAGING_KEY, staged);
    harness.client = Object.assign(clientAnswering(accepted), {
      requestWithSignalRequiringHostMethodVersion: () =>
        Promise.reject(rpcError("E_INVALID_ARGUMENT")),
    });
    const { result } = renderHook(() => useMoveToTarget(selectedFolder), {
      wrapper,
    });
    act(() => result.current.move());
    await waitFor(() => expect(result.current.rejectedFolders).toBe(true));
    expect(harness.closed).not.toHaveBeenCalled();
    expect(getChatLiveMove("epic-1", "chat-1")).toBeNull();
    expect(sendOnDestination(currentWindow).worktreeIntent).toBeNull();
  });

  const imported: WorktreeIntent = {
    entries: [
      {
        kind: "import",
        workspacePath: "/work/app",
        worktreePath: "/trees/app",
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };
  it.each([{ entries: [] }, selectedFolder, imported])(
    "sends the preview on a connection that accepts folder choices ($entries)",
    async (intent) => {
      const send = vi.fn(() => Promise.resolve(accepted));
      const legacy = vi.fn(() => Promise.resolve(accepted));
      harness.client = Object.assign(chatMoveClient(legacy), {
        requestWithSignalRequiringHostMethodVersion: send,
      });
      const view = renderHook(() => useMoveToTarget(intent), { wrapper });
      act(() => view.result.current.move());
      await waitFor(() => expect(harness.closed).toHaveBeenCalledTimes(1));
      expect(send).toHaveBeenCalledWith(
        "chat.continueHere",
        expect.objectContaining({ worktreeIntent: intent }),
        undefined,
        { method: "chat.continueHere", version: { major: 1, minor: 3 } },
      );
      expect(legacy).not.toHaveBeenCalled();
    },
  );

  it("keeps a new worktree move pending past 30 seconds and retries an edited choice with a new operation", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const selected = newWorktree("feature");
    const edited = newWorktree("feature/reviewed");
    function delayedRefusal(
      timeout: number,
    ): Promise<ChatContinueHereResponse> {
      return new Promise((_, reject) => {
        setTimeout(
          () =>
            reject(
              rpcError(timeout < 31_000 ? "RPC_ERROR" : "E_INVALID_ARGUMENT"),
            ),
          Math.min(timeout, 31_000),
        );
      });
    }
    const send = vi.fn(
      (
        _method: "chat.continueHere",
        _request: ChatContinueHereRequest,
        options: HostRequestDispatchOptions,
      ) => delayedRefusal(options.responseTimeoutMs ?? 30_000),
    );
    harness.client = Object.assign(clientAnswering(accepted), {
      requestWithSignalRequiringHostMethodVersion: () => delayedRefusal(30_000),
      requestWithOptions: send,
    });
    const view = renderHook(
      (intent: WorktreeIntent) => useMoveToTarget(intent),
      {
        wrapper,
        initialProps: selected,
      },
    );

    act(() => view.result.current.move());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(view.result.current.moving).toBe(true);
    expect(harness.closed).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      "chat.continueHere",
      expect.objectContaining({ worktreeIntent: selected }),
      expect.objectContaining({
        responseTimeoutMs: 630_000,
        requiredHostMethodVersion: {
          method: "chat.continueHere",
          version: { major: 1, minor: 3 },
        },
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(view.result.current.rejectedFolders).toBe(true);
    expect(view.result.current.moving).toBe(false);
    expect(harness.closed).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(accepted);
    view.rerender(edited);
    vi.useRealTimers();
    act(() => view.result.current.move());
    await waitFor(() => expect(harness.closed).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(2);
    const first = send.mock.calls[0][1];
    const second = send.mock.calls[1][1];
    expect(second.worktreeIntent).toEqual(edited);
    expect(second.operationId).not.toBe(first.operationId);
  });

  it("sends without the previous pick even when the move reply is lost", async () => {
    const staged = newWorktree("before-disconnect");
    useWorktreeIntentStagingStore
      .getState()
      .stageIntent(TARGET_STAGING_KEY, staged);
    const failure = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Connection dropped",
      requestId: "req-1",
      method: "chat.continueHere",
      fatalDetails: null,
    });
    harness.client = Object.assign(clientAnswering(accepted), {
      requestWithSignalRequiringHostMethodVersion: () =>
        Promise.reject(failure),
      requestWithOptions: () => Promise.reject(failure),
    });
    const view = renderHook(() => useMoveToTarget(newWorktree("feature")), {
      wrapper,
    });
    act(() => view.result.current.move());
    await waitFor(() => expect(harness.closed).toHaveBeenCalledTimes(1));
    expect(harness.toastFromHostError).toHaveBeenCalledWith(
      failure,
      expect.any(String),
    );
    expect(sendOnDestination(currentWindow).worktreeIntent).toBeNull();
  });

  it.each(["snapshot", "failed"] as const)(
    "settles from the warm destination stream after the tile closes (%s)",
    async (outcome) => {
      await pressContinue(accepted);
      const registry = getChatSessionRegistry();
      const streams: ChatStreamCallbacks[] = [];
      const chat = registry.acquire(
        { ...destination, scopeKey: "moved-chat" },
        () => ({
          ...createFixtureChatSession(destination, streams),
          servingHostId: TARGET_HOST_ID,
        }),
      );
      registry.release(
        destination.epicId,
        destination.chatId,
        destination.hostId,
      );
      act(() => {
        if (outcome === "snapshot") {
          chat.store.setState({
            snapshotLoaded: true,
            connectionStatus: "open",
            transcriptBaselineEpoch: chat.store.getState().connectionEpoch,
          });
        } else {
          const stream = streams.at(-1);
          if (!stream) throw new Error("expected a destination stream");
          stream.onConnectionStatus(
            "closed",
            {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                code: "CHAT_MOVE_FAILED",
                reason: "Give failed",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            },
            null,
            null,
          );
        }
      });
      const move = getChatLiveMove(destination.epicId, destination.chatId);
      noteHostListRead(TARGET_HOST_ID, destination.epicId, new Set());
      expect(isChatContinuingOnItsHost(destination)).toBe(false);
      if (outcome === "snapshot") expect(move).toBeNull();
      else {
        expect(move?.phase).toBe("failed");
        expect(
          readNumberedChatMove(destination.epicId, destination.chatId)?.pending,
        ).toBeNull();
      }
    },
  );

  it("holds the destination from the press, and once accepted names it in the cached chat list", async () => {
    const reply = heldReply();
    const listKey = cloudChatListQueryKey({
      hostId: SOURCE_HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId: "epic-1",
    });
    queryClient.setQueryData(listKey, {
      chats: [
        {
          identity: {
            taskId: "epic-1",
            chatId: "chat-1",
            ownerUserId: VIEWER_ID,
          },
          ownerHostId: SOURCE_HOST_ID,
        },
      ],
    });
    const { result } = renderMove();

    act(() => result.current.move());

    expect(getChatLiveMove("epic-1", "chat-1")).toMatchObject({
      phase: "moving",
      sourceHostId: SOURCE_HOST_ID,
      targetHostId: TARGET_HOST_ID,
      targetLabel: "This Mac",
    });
    expect(isChatContinuingOnItsHost(destination)).toBe(true);

    reply.resolve(accepted);
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));

    // Still moving: the destination tile ends it once its session is live.
    expect(getChatLiveMove("epic-1", "chat-1")?.phase).toBe("moving");
    expect(queryClient.getQueryData(listKey)).toMatchObject({
      chats: [{ ownerHostId: TARGET_HOST_ID }],
    });
  });

  it("ignores an earlier numbered reply even after the later press cleared its move UI", async () => {
    const earlier = Promise.withResolvers<ChatContinueHereResponse>();
    const later = Promise.withResolvers<ChatContinueHereResponse>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => earlier.promise)
      .mockImplementationOnce(() => later.promise);
    harness.client = chatMoveClient(request);
    const view = renderMove();

    act(() => view.result.current.move());
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    act(() => view.result.current.move());
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    later.resolve(accepted);
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    act(() => clearChatLiveMove("epic-1", "chat-1"));

    await act(async () => {
      earlier.resolve({
        ...accepted,
        ownerHostId: MOVED_TO_HOST_ID,
        ownerEpoch: 7,
      });
      await earlier.promise;
    });
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    expect(harness.openTile.mock.calls[0][0].node.hostId).toBe(TARGET_HOST_ID);
  });

  it("opens the chat on its new host even when what pressed Move is gone", async () => {
    const reply = heldReply();
    const view = renderMove();
    act(() => view.result.current.move());
    view.unmount();

    reply.resolve(accepted);

    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(harness.closed).not.toHaveBeenCalled();
  });

  it("ends a stale refusal on the destination as pressed, and on the owner the answer names", async () => {
    const onNamedOwner = { ...destination, hostId: MOVED_TO_HOST_ID };
    cacheChatSession(destination, "CHAT_NOT_VISIBLE");
    cacheChatSession(onNamedOwner, "CHAT_NOT_VISIBLE");
    const reply = heldReply();
    const { result } = renderMove();

    act(() => result.current.move());

    expect(holdsCachedChatSession(destination)).toBe(false);
    expect(holdsCachedChatSession(onNamedOwner)).toBe(true);
    reply.resolve({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: MOVED_TO_HOST_ID,
      ...MOVED_STAY,
    });
    await waitFor(() => {
      expect(holdsCachedChatSession(onNamedOwner)).toBe(false);
    });
  });

  it("opens again, once and before the move counts as accepted, the sessions an earlier move there closed", async () => {
    const addresses = {
      closedByMove: destination,
      otherChat: { ...destination, chatId: "chat-2" },
      otherHost: { ...destination, hostId: MOVED_TO_HOST_ID },
    };
    for (const address of Object.values(addresses)) {
      cacheChatSession(address, "CHAT_MOVE_FAILED");
    }
    const acceptedAtReopen: Array<boolean | undefined> = [];
    const reopened = vi.fn(() => {
      acceptedAtReopen.push(getChatLiveMove("epic-1", "chat-1")?.accepted);
      // A store that cannot reopen must not stop the rest of the move.
      throw new Error("no stream");
    });
    const leftAlone = vi.fn();
    watchRetry(addresses.closedByMove, reopened);
    watchRetry(addresses.otherChat, leftAlone);
    watchRetry(addresses.otherHost, leftAlone);

    await pressContinue(accepted);

    expect(acceptedAtReopen).toEqual([false]);
    expect(leftAlone).not.toHaveBeenCalled();
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    expect(getChatLiveMove("epic-1", "chat-1")?.accepted).toBe(true);
  });

  it("leaves a session closed for another reason as it is", async () => {
    cacheChatSession(destination, "CHAT_STORE_UNUSABLE");
    const retry = vi.fn();
    watchRetry(destination, retry);

    await pressContinue(accepted);

    expect(retry).not.toHaveBeenCalled();
  });

  // The banner adds its own headline, so a generic failure carries no detail.
  it.each([
    { code: "RPC_ERROR", shown: null },
    { code: "E_INVALID_ARGUMENT", shown: null },
    { code: "TASK_UPDATING", shown: TASK_UPDATING_MESSAGE },
    {
      code: "CHAT_STORE_FEATURE_UNAVAILABLE",
      shown: "This computer can't take this agent yet.",
    },
  ] as const)(
    "releases the destination on $code, keeping a failure whose retry presses again",
    async ({ code, shown }) => {
      const request = vi
        .fn<() => Promise<ChatContinueHereResponse>>()
        .mockRejectedValueOnce(rpcError(code))
        .mockResolvedValue(accepted);
      harness.client = chatMoveClient(request);
      const { result } = renderMove();
      const operationIds: Array<string | null | undefined> = [];

      act(() => result.current.move());
      operationIds.push(getChatLiveMove("epic-1", "chat-1")?.operationId);
      await waitFor(() => {
        expect(getChatLiveMove("epic-1", "chat-1")?.phase).toBe("failed");
      });
      expect(getChatLiveMove("epic-1", "chat-1")?.errorMessage).toBe(shown);
      expect(isChatContinuingOnItsHost(destination)).toBe(false);

      act(() => getChatLiveMove("epic-1", "chat-1")?.retry?.());
      operationIds.push(getChatLiveMove("epic-1", "chat-1")?.operationId);

      await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(2);
      expect(new Set(operationIds).size).toBe(2);
      expect(getChatLiveMove("epic-1", "chat-1")?.phase).toBe("moving");
      expect(isChatContinuingOnItsHost(destination)).toBe(true);
    },
  );
});

describe("the transcript a move carries", () => {
  const source = {
    hostId: SOURCE_HOST_ID,
    epicId: "epic-1",
    chatId: "chat-1",
  };
  const sessionMessage = userMessage("session-row", 1);
  const sessionWindow: TranscriptWindow = {
    ...emptyTranscriptWindow(),
    rowCount: 1,
  };

  afterEach(() => {
    clearNewTaskBots();
  });

  function pressAndReadMove() {
    harness.client = chatMoveClient(
      () => Promise.withResolvers<ChatContinueHereResponse>().promise,
    );
    const { result } = renderMove();
    act(() => result.current.move());
    return getChatLiveMove("epic-1", "chat-1");
  }

  /**
   * A bot chat switched to Detailed, whose session holds loaded Focused rows
   * and whose Detailed window `beside` is still to be answered.
   */
  function switchedToDetailed() {
    noteNewTaskBot(SOURCE_HOST_ID, "epic-1", "chat-1");
    setCourierDetailedView("chat-1", true);
    const session = createFixtureChatSession(source, []);
    const beside = createFixtureChatSession(source, []);
    const owned = createChatTranscriptViews({
      session: session.store,
      opensIn: "focused",
      focusedIndexSupported: () => true,
      openWindow: () => ({
        store: beside.store,
        acceptMessage: () => undefined,
        closeStream: () => undefined,
        setVisible: () => undefined,
        setReadsResting: () => undefined,
        dispose: beside.dispose,
      }),
      onOpenFailed: (cause) => {
        throw cause;
      },
    });
    getChatSessionRegistry().acquire(
      { ...source, scopeKey: "transcript-views-fixture" },
      () => ({ ...session, transcripts: owned.views }),
    );
    const focusedWindow: TranscriptWindow = {
      ...sessionWindow,
      focused: { ruleVersion: 1 },
    };
    session.store.setState({
      snapshotLoaded: true,
      connectionStatus: "open",
      messages: [sessionMessage],
      currentComposerSettings: PRESTART_SETTINGS,
      transcriptWindow: focusedWindow,
    });
    owned.views.open("detailed");
    return { owned, beside, focusedWindow };
  }

  it("is that of the view on screen, not the session's Focused window", () => {
    const { owned, beside } = switchedToDetailed();
    const detailedMessage = userMessage("detailed-row", 2);
    const detailedWindow: TranscriptWindow = {
      ...emptyTranscriptWindow(),
      rowCount: 2,
    };
    beside.store.setState({
      snapshotLoaded: true,
      messages: [detailedMessage],
      transcriptWindow: detailedWindow,
    });

    const move = pressAndReadMove();

    expect(move?.carriedSettings).toEqual(PRESTART_SETTINGS);
    expect(move?.carriedMessages).toEqual([detailedMessage]);
    expect(move?.carriedTranscriptWindow).toBe(detailedWindow);
    owned.dispose();
  });

  it("is the session's while the switched-to view is still loading behind it", () => {
    const { owned, focusedWindow } = switchedToDetailed();

    const move = pressAndReadMove();

    expect(move?.carriedMessages).toEqual([sessionMessage]);
    expect(move?.carriedTranscriptWindow).toBe(focusedWindow);
    owned.dispose();
  });

  it("carries the starting tile's cloud copy when the source computer is offline", () => {
    const session = createFixtureChatSession(source, []);
    getChatSessionRegistry().acquire(
      { ...source, tileInstanceId: "moving-tile", scopeKey: "owner-copy" },
      () => session,
    );
    session.store.setState({
      snapshotLoaded: true,
      messages: [sessionMessage],
      currentComposerSettings: PRESTART_SETTINGS,
      transcriptWindow: sessionWindow,
    });
    const move = pressAndReadMove();
    expect(move?.carriedMessages).toEqual([sessionMessage]);
    expect(move?.carriedTranscriptWindow).toBe(sessionWindow);
    expect(move?.carriedSettings).toEqual(PRESTART_SETTINGS);
  });

  it("is the session's when the session keeps no window per view", () => {
    cacheChatSession(source, null);
    getChatSessionRegistry()
      .peek(source.epicId, source.chatId, source.hostId)
      ?.store.setState({
        snapshotLoaded: true,
        messages: [sessionMessage],
        transcriptWindow: sessionWindow,
      });

    const move = pressAndReadMove();

    expect(move?.carriedMessages).toEqual([sessionMessage]);
    expect(move?.carriedTranscriptWindow).toBe(sessionWindow);
  });
});

describe("a move's answer", () => {
  it("keeps the same draft, image, annotation and selection through Change host", async () => {
    const address = { epicId: "epic-1", chatId: "chat-1" };
    useWorktreeIntentStagingStore
      .getState()
      .stageIntent(TARGET_STAGING_KEY, newWorktree("prior"));
    writeTransferDraft(address, "keep this");
    const draft = readComposerDraftSnapshot(address);
    expect(draft.browserAnnotations).toHaveLength(1);
    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node.hostId).toBe(TARGET_HOST_ID);
    expect(
      readComposerDraftSnapshot({ ...address, chatId: intent.node.id }),
    ).toEqual(draft);
  });

  it("opens the same chat on the picked host, asked of that host, without transferring a draft", async () => {
    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: TARGET_HOST_ID,
    });
    expect(intent).not.toHaveProperty("draft");
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    },
    {
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
      ...MOVED_STAY,
    },
  ] satisfies readonly ChatContinueHereResponse[])(
    "keeps the numbered destination from a $kind reply after the live hold clears",
    async (answer) => {
      await pressContinue(answer);
      act(() => clearChatLiveMove("epic-1", "chat-1"));
      expect(
        resolveMovedChatOwnerHostId({
          epicId: "epic-1",
          chatId: "chat-1",
          tileHostId: SOURCE_HOST_ID,
          tileOwnerUserId: MOVED_STAY.ownerUserId,
          viewerUserId: VIEWER_ID,
          witnessOwnerHostId: SOURCE_HOST_ID,
          chatRecordRefs: undefined,
          projectedChat: null,
          cloudChats: undefined,
          cloudChatsFetching: false,
          armChats: undefined,
        }),
      ).toBe(answer.ownerHostId);
    },
  );

  it("opens a tab on the owner host the answer names when another press already moved the chat", async () => {
    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.toast).not.toHaveBeenCalled();
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: MOVED_TO_HOST_ID,
    });
  });
});

describe("reopening a numbered move", () => {
  const epicId = "epic-1";
  const chatId = "chat-1";
  const ownerUserId = MOVED_STAY.ownerUserId;
  const host3 = "host-third";
  const source = { hostId: SOURCE_HOST_ID, ownerEpoch: 3 };
  const destination = { hostId: TARGET_HOST_ID, ownerEpoch: 4 };
  const later = { hostId: host3, ownerEpoch: 5 };

  beforeEach(() => {
    getOpenEpicRegistry().acquire(epicId, () =>
      openStoreForTest({
        epicId,
        userId: ownerUserId,
        factories: silentLaneFactories(),
        writeCommand: null,
      }),
    );
  });
  afterEach(() => releaseOpenEpicSession(epicId));

  function hold(...rows: Pick<ChatRecordRef, "hostId" | "ownerEpoch">[]): void {
    const task = getOpenEpicRegistry().peek(epicId);
    if (task === null) throw new Error("expected an open task");
    act(() =>
      task.store.setState({
        chatRecordRefs: {
          ...task.store.getState().chatRecordRefs,
          byKey: Object.fromEntries(
            rows.map((row) => [
              row.hostId,
              {
                ...row,
                chatId,
                ownerUserId,
                title: "Agent",
                publicId: null,
                pendingMove: false,
                deltaSeq: null,
                listedHarnessId: null,
                runSettingsSummary: null,
              },
            ]),
          ),
        },
      }),
    );
  }

  async function acceptMove(): Promise<void> {
    hold(source);
    await pressContinue({
      kind: "accepted",
      ownerHostId: TARGET_HOST_ID,
      ownerUserId,
      ownerEpoch: 4,
      operationId: OPERATION_ID,
    });
  }

  function reopenedHost(hostId: string): string | undefined {
    const restored = relocateMovedChatsInCanvas(
      createSingleTileCanvas({
        id: chatId,
        type: "chat",
        instanceId: "reopened-chat",
        name: "Agent",
        hostId,
        ownerUserId,
      }),
      epicId,
      queryClient,
    );
    return Object.values(restored.tilesByInstanceId).find(
      (tile) => tile?.type === "chat",
    )?.hostId;
  }

  it.each([false, true])(
    "lets the unnumbered owner answer lead after a refused press only before a numbered reply (had reply: %s)",
    async (hadAnswer) => {
      hold(source);
      if (hadAnswer) {
        await pressContinue({
          kind: "ready",
          operationId: OPERATION_ID,
          ownerHostId: TARGET_HOST_ID,
          ownerEpoch: 4,
          ownerUserId,
        });
      }
      harness.client = clientAnswering({
        kind: "refused",
        reason: "source-live",
        ownerHostId: SOURCE_HOST_ID,
      });
      const view = renderMove();
      act(() => view.result.current.move());
      await waitFor(() =>
        expect(view.result.current.refusal).toBe("held-by-source"),
      );

      const refs = getOpenEpicRegistry()
        .peek(epicId)
        ?.store.getState().chatRecordRefs;
      expect(
        resolveMovedChatOwnerHostId({
          epicId,
          chatId,
          tileHostId: SOURCE_HOST_ID,
          tileOwnerUserId: ownerUserId,
          viewerUserId: ownerUserId,
          projectedChat: null,
          chatRecordRefs: refs?.byKey,
          cloudChats: undefined,
          cloudChatsFetching: false,
          armChats: undefined,
          witnessOwnerHostId: host3,
        }),
      ).toBe(hadAnswer ? TARGET_HOST_ID : host3);
    },
  );

  it.each(["accepted", "ready", "already-moved"] as const)(
    "handles a latest %s reply after the destination has already ended its wait",
    async (replyKind) => {
      hold(source);
      const reply = Promise.withResolvers<ChatContinueHereResponse>();
      const request = vi.fn(() => reply.promise);
      harness.client = chatMoveClient(request);
      const view = renderMove();
      act(() => view.result.current.move());
      await waitFor(() => expect(request).toHaveBeenCalledOnce());
      const move = getChatLiveMove(epicId, chatId);
      if (move === null) throw new Error("expected a live move");

      act(() => {
        endPendingChatMove(epicId, chatId, move.operationId);
        clearChatLiveMove(epicId, chatId);
      });
      const stay = { ownerHostId: TARGET_HOST_ID, ownerUserId, ownerEpoch: 4 };
      reply.resolve(
        replyKind === "already-moved"
          ? { kind: "refused", reason: "already-moved", ...stay }
          : { kind: replyKind, operationId: OPERATION_ID, ...stay },
      );
      await waitFor(() => expect(harness.closed).toHaveBeenCalledOnce());

      if (replyKind === "accepted") {
        expect(harness.openTile).not.toHaveBeenCalled();
        expect(reopenedHost(SOURCE_HOST_ID)).toBe(SOURCE_HOST_ID);
        hold(destination);
      }
      expect(reopenedHost(SOURCE_HOST_ID)).toBe(TARGET_HOST_ID);
      expect(getChatLiveMove(epicId, chatId)).toBeNull();
    },
  );

  it("stays on the source after an accepted Give fails and its banner is dismissed", async () => {
    await acceptMove();
    expect(reopenedHost(SOURCE_HOST_ID)).toBe(TARGET_HOST_ID);

    const move = getChatLiveMove(epicId, chatId);
    if (move === null) throw new Error("expected a live move");
    act(() => {
      failChatLiveMove({ ...move, errorMessage: "Give failed" });
      clearChatLiveMove(epicId, chatId);
    });
    expect(reopenedHost(SOURCE_HOST_ID)).toBe(SOURCE_HOST_ID);
  });

  it("keeps the newer record that a reopen saw when the next list is partial", async () => {
    await acceptMove();
    hold(later);
    expect(reopenedHost(TARGET_HOST_ID)).toBe(host3);

    hold(destination);
    expect(reopenedHost(host3)).toBe(host3);
  });

  it("keeps confirmed and pending across a cleared banner, and follows a move that lands after destination loss", async () => {
    await acceptMove();
    act(() => clearChatLiveMove(epicId, chatId));
    hold({ hostId: host3, ownerEpoch: 2 });
    expect(reopenedHost(SOURCE_HOST_ID)).toBe(TARGET_HOST_ID);

    act(() => endPendingChatMoveOnHost(epicId, chatId, TARGET_HOST_ID));
    expect(reopenedHost(host3)).toBe(SOURCE_HOST_ID);

    hold(destination);
    expect(reopenedHost(SOURCE_HOST_ID)).toBe(TARGET_HOST_ID);
  });

  it("discards the numbered stay when the task session is discarded", async () => {
    await acceptMove();
    expect(reopenedHost(SOURCE_HOST_ID)).toBe(TARGET_HOST_ID);
    act(() => releaseOpenEpicSession(epicId));
    getOpenEpicRegistry().acquire(epicId, () =>
      openStoreForTest({
        epicId,
        userId: ownerUserId,
        factories: silentLaneFactories(),
        writeCommand: null,
      }),
    );

    hold({ hostId: host3, ownerEpoch: 2 });
    expect(reopenedHost(host3)).toBe(host3);
  });
});

describe("the task lists after a move", () => {
  const TASK_HOSTS_METHOD = "epic.listTaskHosts" as const;

  function cloudChatsKey(taskId: string): readonly unknown[] {
    return cloudChatListQueryKey({
      hostId: TARGET_HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId,
    });
  }

  function taskHostsKey(taskId: string): readonly unknown[] {
    return [
      ...hostQueryKeys.method<HostRpcRegistry, typeof TASK_HOSTS_METHOD>(
        TARGET_HOST_ID,
        TASK_HOSTS_METHOD,
        { taskId },
      ),
      VIEWER_ID,
    ];
  }

  function seedLists(): void {
    for (const taskId of ["epic-1", "epic-2"]) {
      queryClient.setQueryData(cloudChatsKey(taskId), { chats: [] });
      queryClient.setQueryData(taskHostsKey(taskId), { hosts: [] });
    }
  }

  function invalidated(key: readonly unknown[]): boolean | undefined {
    return queryClient.getQueryState(key)?.isInvalidated;
  }

  it("refreshes this task's chat list and host list once the chat is accepted elsewhere, and no other task's", async () => {
    seedLists();
    expect(
      hostQueryKeys.matchesMethodOnAnyHost(
        cloudChatsKey("epic-1"),
        "epic.listCloudChats",
      ),
    ).toBe(true);

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(true);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(true);
    expect(invalidated(cloudChatsKey("epic-2"))).toBe(false);
    expect(invalidated(taskHostsKey("epic-2"))).toBe(false);
  });

  function cloudChatOwnedBy(ownerHostId: string): CloudChatSummary {
    return {
      identity: {
        taskId: "epic-1",
        chatId: "chat-1",
        ownerUserId: VIEWER_ID,
      },
      ownerHostId,
      createdAt: 1,
      visibility: "task",
      title: null,
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 1,
      headSha256: null,
      publishedAt: null,
      throughRecordSeq: null,
      isOwnedByViewer: true,
    };
  }

  it("ends with the target as the chat's owner when the first list read, still pending, answers with the source host after the move", async () => {
    let releaseFirstRead: (
      answer: ListCloudChatsResponseV13,
    ) => void = () => {};
    const firstRead = new Promise<ListCloudChatsResponseV13>((resolve) => {
      releaseFirstRead = resolve;
    });
    let reads = 0;
    const observer = new QueryObserver<ListCloudChatsResponseV13>(queryClient, {
      queryKey: cloudChatsKey("epic-1"),
      queryFn: () => {
        reads += 1;
        return reads === 1
          ? firstRead
          : Promise.resolve({ chats: [cloudChatOwnedBy(TARGET_HOST_ID)] });
      },
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(reads).toBe(1);

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });
    releaseFirstRead({ chats: [cloudChatOwnedBy(SOURCE_HOST_ID)] });

    await waitFor(() => {
      expect(
        observer.getCurrentResult().data?.chats.map((chat) => chat.ownerHostId),
      ).toEqual([TARGET_HOST_ID]);
    });
    expect(reads).toBe(2);
    unsubscribe();
  });

  it("refreshes the same lists when the chat is already moved", async () => {
    seedLists();

    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
      ...MOVED_STAY,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(true);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(true);
    expect(invalidated(cloudChatsKey("epic-2"))).toBe(false);
  });

  it("leaves the lists alone when the continue is refused without moving the chat", async () => {
    seedLists();

    await pressContinue({
      kind: "refused",
      reason: "never-published",
      ownerHostId: null,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(false);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(false);
  });
});

describe("a move's error", () => {
  it("says in one sentence the agent can't continue here yet, and opens nothing, when the target's store cannot keep the chat", async () => {
    await pressIn(
      renderMove(),
      clientFailing(rpcError("CHAT_STORE_FEATURE_UNAVAILABLE")),
    );

    expect(harness.toast).toHaveBeenCalledWith(
      "This agent can't continue here yet.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("says the task's chats are still being updated, and opens nothing, when the target refuses with TASK_UPDATING", async () => {
    await pressIn(renderMove(), clientFailing(rpcError("TASK_UPDATING")));

    expect(harness.toast).toHaveBeenCalledWith(
      "This task's chats are still being updated. Try again shortly.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("toasts any other error", async () => {
    await pressIn(renderMove(), clientFailing(rpcError("RPC_ERROR")));

    expect(harness.toastFromHostError).toHaveBeenCalledTimes(1);
  });
});

describe("a move names the chat by its kind", () => {
  const handles: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.dispose();
  });

  function row(id: string, overrides: Partial<ChatProjection>): ChatProjection {
    return {
      id,
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: SOURCE_HOST_ID,
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  /** A task whose chat-1 is read as `overrides` say, or a task with no chat-1. */
  function taskHolding(
    overrides: Partial<ChatProjection> | null,
  ): OpenedStoreForTest {
    const handle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handles.push(handle);
    const rows =
      overrides === null ? [] : [row("chat-1", overrides), row("parent", {})];
    handle.store.setState({
      chats: {
        allIds: rows.map((chat) => chat.id),
        byId: Object.fromEntries(rows.map((chat) => [chat.id, chat])),
      },
    });
    return handle;
  }

  function renderMoveIn(
    task: OpenedStoreForTest,
  ): RenderHookResult<ChatMove, undefined> {
    return renderHook(() => useMoveToTarget(undefined), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <EpicSessionContext.Provider value={task}>
          {wrapper({ children })}
        </EpicSessionContext.Provider>
      ),
    });
  }

  const storeRefusal = (): HostClient<HostRpcRegistry> =>
    clientFailing(rpcError("CHAT_STORE_FEATURE_UNAVAILABLE"));
  const otherFailure = (): HostClient<HostRpcRegistry> =>
    clientFailing(rpcError("RPC_ERROR"));

  const KINDS = [
    ["bot", {}, "bot"],
    ["thread", { chatKind: "thread" }, "thread"],
    ["agent", { parentId: "parent", parentKind: "chat" }, "worker"],
  ] as const;

  it.each(KINDS)(
    "says %s in every sentence about a %s",
    async (_kind, overrides, noun) => {
      const task = taskHolding(overrides);

      await pressIn(renderMoveIn(task), storeRefusal());
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} can't continue here yet.`,
      );

      await pressIn(renderMoveIn(task), otherFailure());
      expect(harness.toastFromHostError).toHaveBeenLastCalledWith(
        expect.anything(),
        `Couldn't continue this ${noun} here.`,
      );

      await pressIn(
        renderMoveIn(task),
        clientAnswering({
          kind: "refused",
          reason: "never-published",
          ownerHostId: null,
        }),
      );
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} has nothing saved to continue from.`,
      );
    },
  );

  it("says agent for a chat the task holds no row for", async () => {
    await pressIn(renderMoveIn(taskHolding(null)), storeRefusal());
    expect(harness.toast).toHaveBeenLastCalledWith(
      "This agent can't continue here yet.",
    );
    await pressIn(renderMoveIn(taskHolding(null)), otherFailure());
    expect(harness.toastFromHostError).toHaveBeenLastCalledWith(
      expect.anything(),
      "Couldn't continue this agent here.",
    );
  });
});

describe("in-place tab replacement", () => {
  function openEpicWithChat(id: string, hostId: string, tabId: string): string {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, {
      id,
      instanceId: `${id}-${hostId}`,
      type: "chat",
      name: id,
      hostId,
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const match = Object.values(canvas.tilesByInstanceId).find(
      (tile) =>
        tile?.type === "chat" && tile.id === id && tile.hostId === hostId,
    );
    if (match === undefined) throw new Error(`expected tile ${id}@${hostId}`);
    return match.instanceId;
  }

  it("replaces an active moved chat tab at its pane index with a fresh instance without recording a closed tile", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const beforeId = openEpicWithChat("chat-before", SOURCE_HOST_ID, tabId);
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const afterId = openEpicWithChat("chat-after", SOURCE_HOST_ID, tabId);
    // Re-opening dedupes and makes chat-1 the active middle tab.
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "focus-chat-1",
      type: "chat",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
    });

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const state = useEpicCanvasStore.getState();
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toHaveLength(3);
    const [first, middle, last] = pane.tabInstanceIds;
    expect(first).toBe(beforeId);
    expect(last).toBe(afterId);
    expect(middle).not.toBe(sourceId);
    expect(pane.activeTabId).toBe(middle);
    expect(canvas.tilesByInstanceId[sourceId]).toBeUndefined();
    expect(canvas.tilesByInstanceId[middle]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: TARGET_HOST_ID,
      name: "Agent",
    });
    expect(state.closedTilePayloadsByTabId[tabId]).toBeUndefined();
  });

  it("replaces an inactive tab without stealing focus from the active tab", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const otherId = openEpicWithChat("chat-other", SOURCE_HOST_ID, tabId);

    await pressContinue({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.tabInstanceIds[0]).not.toBe(sourceId);
    expect(pane.tabInstanceIds[1]).toBe(otherId);
    expect(pane.activeTabId).toBe(otherId);
    expect(canvas.tilesByInstanceId[pane.tabInstanceIds[0]]).toMatchObject({
      id: "chat-1",
      hostId: TARGET_HOST_ID,
    });
  });

  it("closes the old tab and keeps the existing destination tab under the claimed public ID", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const publicId = "claimed-chat-1";
    const handle = openStoreForTest({
      epicId: "epic-1",
      userId: VIEWER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire("epic-1", () => handle);
    onTestFinished(() => {
      registry.disposeAll();
      handle.dispose();
    });
    handle.store.getState().applyChatRecordRefs(
      [
        {
          chatId: "chat-1",
          title: "Agent",
          ownerUserId: VIEWER_ID,
          originHostId: SOURCE_HOST_ID,
          pendingMove: false,
          runSettingsSummary: null,
          ownerEpoch: 0,
          publicId,
        },
      ],
      null,
      true,
      useAuthStore.getState().contextMetadata?.userId ?? "",
    );
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "source-chat-1",
      type: "chat",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
      publicId,
    });
    const initialCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const [initialPane] = collectPanes(initialCanvas?.root ?? null);
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(tabId, initialPane.id, "right", {
        id: "chat-1",
        instanceId: "dest-chat-1",
        type: "chat",
        name: "Agent",
        hostId: TARGET_HOST_ID,
        publicId,
      });
    const beforeCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (beforeCanvas === undefined) throw new Error("expected canvas");
    const destTile = Object.values(beforeCanvas.tilesByInstanceId).find(
      (tile) => tile?.hostId === TARGET_HOST_ID,
    );
    if (destTile === undefined) throw new Error("expected destination tile");

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const afterCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (afterCanvas === undefined) throw new Error("expected canvas");
    const panes = collectPanes(afterCanvas.root);
    expect(panes).toHaveLength(1);
    expect(panes[0].tabInstanceIds).toEqual([destTile.instanceId]);
    expect(Object.values(afterCanvas.tilesByInstanceId)).toEqual([destTile]);
  });

  it("leaves a terminal tile with the same id untouched and falls back to openTile", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "term-1",
      type: "terminal",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
      titleSource: "manual",
      cwd: "/tmp",
    });

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(canvas.tilesByInstanceId[pane.tabInstanceIds[0]]).toMatchObject({
      id: "chat-1",
      type: "terminal",
      hostId: SOURCE_HOST_ID,
    });
  });

  it("keeps the existing instance when the answer reports the chat is still on sourceHostId", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);

    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: SOURCE_HOST_ID,
      ...MOVED_STAY,
    });

    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toEqual([sourceId]);
  });
});
