import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ChatRecordSummaryV110 } from "@traycer/protocol/host/epic/chat-records";
import type {
  CreateChatRequestV16,
  SetChatArchivedRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import type { SideConversation } from "@/lib/bots-in-tasks/start-thread";
import { OLDER_TASK_COMPUTER_NOTICE } from "@/lib/bots-in-tasks/older-computer";
import {
  BASE_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    getToasts: vi.fn(() => []),
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => null,
}));

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
  getHostBindingSnapshot: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

const TASK_ID = "task-start-thread";
const BOT_ID = "bot-start-thread";
const OWNER_ID = "viewer-start-thread";
const SCOPE_KEY = "start-thread-test";
const SETTLE_MS = 1_000;
/** A computer other than the one the task's session is served by. */
const OTHER_HOST_ID = "other-host";

function chatRow(
  chatId: string,
  overrides: Partial<ChatRecordSummaryV110>,
  hostId: string,
): ChatRecordSummaryV110 {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    chatKind: "bot",
    ...overrides,
  };
}

interface ChatSessionFixture {
  readonly loadEmpty: () => void;
}

interface App {
  readonly tabId: string;
  /** Every `epic.createChat` the host was sent, in order. */
  readonly createChatRequests: CreateChatRequestV16[];
  /** Every `epic.setChatArchived` the host was sent, in order. */
  readonly archiveRequests: SetChatArchivedRequest[];
  /** Resolves every held `epic.createChat`, each with the chat id it asked for. */
  readonly answerCreates: () => void;
  readonly createTaskBot: () => void;
  /** The task's own computer shakes hands as a Traycer that labels no chats. */
  readonly runOlderTraycerOnTaskHost: () => void;
  /** `hostId` shakes hands as a Traycer that labels no chats. */
  readonly runOlderTraycerOn: (hostId: string) => void;
  /** The task's status lane names the bot as one that could not be checked. */
  readonly nameBotUnchecked: () => void;
  readonly startFreshThread: () => void;
  /** Where a `/btw` asked in `chatId`, shown on `hostId`, goes. */
  readonly sideConversationOf: (
    chatId: string,
    hostId: string,
  ) => SideConversation;
  /** The host's id for the task's own computer. */
  readonly taskHostId: string;
  /** `hostId` shakes hands with `epic.createChat` at `1.minor`. */
  readonly negotiateCreateChat: (hostId: string, minor: number) => void;
  /**
   * The connection `epic.createChat` rides shakes hands at `1.minor`, whatever
   * the cached manifest says: a computer that rolled back since it was read.
   */
  readonly connectionNegotiatesCreateChat: (minor: number) => void;
  /** The person branches a thread from the bot's message with `text`. */
  readonly startThreadFrom: (messageId: string, text: string) => void;
  /** What a thread with `title`, branched from `anchorText`, is called. */
  readonly threadDisplayTitle: (
    title: string,
    anchorText: string | null,
  ) => string;
  readonly recordBotGreeting: (chatId: string) => void;
  readonly putRows: (
    rows: ReadonlyArray<(hostId: string) => ChatRecordSummaryV110>,
  ) => void;
  readonly markChatListAnswered: () => void;
  /** Opens the chat's tab in the task's canvas, as a restored tab opens. */
  readonly openChatTab: (chatId: string) => void;
  /** The chat's session as its tab acquires it: present, not yet loaded. */
  readonly acquireSession: (chatId: string) => ChatSessionFixture;
  readonly chatTabIds: () => string[];
  /** Every chat the task's store shows, pending creations included. */
  readonly taskChatIds: () => string[];
  /** Whether the task's store holds the chat, not archived. */
  readonly isLiveChat: (chatId: string) => boolean;
  /** Opens a chat in the task's bots pane, as a restored bot opens. */
  readonly openBotsPaneTab: (chatId: string) => void;
  /** The person closes the task's tab. */
  readonly closeTask: () => void;
  /** The person opens the task again, as a click on its row does. */
  readonly reopenTask: () => void;
  /** The person closes the chat's tab in the task's canvas. */
  readonly closeChatTab: (chatId: string) => void;
  readonly isTaskOpen: () => boolean;
  readonly isTaskActive: () => boolean;
  /**
   * The task's status lane reports the chat update as `outcome`, as its
   * `chatMigrationResult` frame does: the store's `chatMigration.result`.
   */
  readonly reportChatMigration: (
    outcome: "waiting-for-next-open" | "done" | "updating" | "could-not-finish",
  ) => void;
  /** The chat shown in front in the bots pane, or null when none is. */
  readonly botsPaneFrontChatId: () => string | null;
  readonly mountWatcher: () => void;
  readonly dispose: () => void;
}

/**
 * A fresh module graph of the app with one task open on one host. Booting
 * again is a reload: module state is gone, localStorage is not.
 */
/**
 * How the host answers `epic.createChat`: at once, never, when the test
 * says, or refusing it (`CreateChatRefusal`).
 */
type CreateChatAnswer = "answer" | "never" | "held" | CreateChatRefusal;

/**
 * A create the host refuses and writes nothing for: a thread the task's chat
 * store cannot hold yet, or any thread while the task's chats are still being
 * updated.
 */
type CreateChatRefusal = "store-not-ready" | "task-updating";

const REFUSAL_CODES = {
  "store-not-ready": "CHAT_STORE_FEATURE_UNAVAILABLE",
  "task-updating": "TASK_UPDATING",
} as const;

/** The task's host and `OTHER_HOST_ID`, the two computers this rig knows. */
function hostEntryFor<Entry extends { readonly hostId: string }>(
  id: string,
  sessionHost: Entry,
): Entry | null {
  if (id === sessionHost.hostId) return sessionHost;
  if (id === OTHER_HOST_ID) return { ...sessionHost, hostId: OTHER_HOST_ID };
  return null;
}

async function bootApp(createChat: CreateChatAnswer): Promise<App> {
  vi.resetModules();
  const [
    { HostClient: HostClientClass },
    { FloorEnforcingMessenger },
    { mockLocalHostEntry },
    { createRequestContextFixture },
    { hostRpcRegistry },
    manifests,
    startThread,
    { closeTaskTile },
    { useEpicCanvasStore },
    { collectPanes, findPaneByRole },
    epicRegistry,
    chatRegistry,
    { newEmptyEpicSession },
    { useAuthStore },
    { createChatSessionStore },
    { IMMEDIATE_STREAM_FLUSH_COORDINATOR },
    { CHAT_STORE_TEST_ENVIRONMENT },
    { recordChatGreeting },
    { createHostQueryInvalidator },
    { ChatGreetingWatcher },
    snapshotLoading,
    { HostRpcError: HostRpcErrorClass },
  ] = await Promise.all([
    import("@traycer-clients/shared/host-client/host-client"),
    import("@/hooks/config/__tests__/floor-enforcing-messenger"),
    import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
    import("@traycer-clients/shared/test-fixtures/request-context"),
    import("@traycer/protocol/host/index"),
    import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"),
    import("@/lib/bots-in-tasks/start-thread"),
    import("@/lib/bots-in-tasks/open-task-pane"),
    import("@/stores/epics/canvas/store"),
    import("@/stores/epics/canvas/tile-tree"),
    import("@/lib/registries/epic-session-registry"),
    import("@/lib/registries/chat-session-registry"),
    import("@/stores/epics/open-epic/test-support/empty-epic-session"),
    import("@/stores/auth/auth-store"),
    import("@/stores/chats/chat-session-store"),
    import("@/stores/chats/stream-flush-coordinator"),
    import("@/stores/chats/test-support/chat-store-test-environment"),
    import("@/stores/task-bots/chat-greeting-store"),
    import("@/lib/host/query-invalidator"),
    import("@/components/task-bots/chat-greeting-watcher"),
    import("@/components/epic-canvas/snapshots/snapshot-loading-context-value"),
    import("@traycer-clients/shared/host-transport/host-messenger"),
  ]);

  // The task's session is stamped with the harness's own host id.
  const hostId = "test-host";
  const hostEntry = { ...mockLocalHostEntry, hostId };
  const createChatRequests: CreateChatRequestV16[] = [];
  const archiveRequests: SetChatArchivedRequest[] = [];
  const heldCreates: Array<() => void> = [];
  const handshake = new Map<string, SchemaVersion>([
    ["epic.createChat", { major: 1, minor: 6 }],
  ]);
  const messenger = new FloorEnforcingMessenger<HostRpcRegistry>(
    {
      registry: hostRpcRegistry,
      requestId: () => `start-thread-${String(createChatRequests.length)}`,
      handlers: {
        "worktree.listBindingsForEpic": () => ({
          rows: [],
          folderlessCwd: null,
        }),
        "epic.createChat": (request: CreateChatRequestV16) => {
          createChatRequests.push(request);
          if (createChat === "never") return new Promise(() => undefined);
          if (
            createChat === "store-not-ready" ||
            createChat === "task-updating"
          ) {
            throw new HostRpcErrorClass({
              code: REFUSAL_CODES[createChat],
              message: "The host refused this create. Nothing was changed.",
              requestId: createChat,
              method: "epic.createChat",
              fatalDetails: null,
            });
          }
          if (createChat === "held") {
            return new Promise<{ chatId: string }>((resolve) => {
              heldCreates.push(() => resolve({ chatId: request.chatId }));
            });
          }
          return { chatId: request.chatId };
        },
        "epic.setChatArchived": (request: SetChatArchivedRequest) => {
          archiveRequests.push(request);
          return { updated: true, outcome: "applied" as const };
        },
        "epic.listChatRecords": () => ({
          kind: "snapshot" as const,
          publicationRedirectRevision: null,
          listStamp: null,
          chats: [],
        }),
      },
    },
    handshake,
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const spine = new HostClientClass<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => hostEntryFor(id, hostEntry),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "start-thread-token",
    }),
  );
  spineRef.value = spine;
  for (const negotiatedHostId of [hostId, OTHER_HOST_ID]) {
    manifests.recordNegotiatedHostManifest(negotiatedHostId, {
      "epic.createChat": { major: 1, minor: 6, supportedMajors: [1] },
      "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
    });
  }
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER_ID, userName: OWNER_ID, email: `${OWNER_ID}@test.dev` },
      { userId: OWNER_ID, username: OWNER_ID },
      [],
    );

  const epic = newEmptyEpicSession(TASK_ID, hostId);
  const canvas = useEpicCanvasStore.getState();
  const tabId =
    canvas.resolveTabIdForEpic(TASK_ID) ?? canvas.openEpicTab(TASK_ID, "Task");
  const sessionClient = spine.createRequester(hostEntry);

  return {
    tabId,
    createChatRequests,
    archiveRequests,
    answerCreates: () => {
      for (const answer of heldCreates.splice(0)) answer();
    },
    runOlderTraycerOnTaskHost: () => {
      manifests.recordNegotiatedHostManifest(
        hostId,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor: 6 },
        }),
      );
    },
    runOlderTraycerOn: (olderHostId) => {
      manifests.recordNegotiatedHostManifest(
        olderHostId,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor: 6 },
        }),
      );
    },
    nameBotUnchecked: () => {
      act(() => {
        epic.store.setState({
          chatMigration: {
            generation: "generation-1",
            seq: 1,
            result: {
              runId: 1,
              quiet: false,
              outcome: "done",
              reason: null,
              kindlessAreUpdating: false,
              exemptChatIds: [],
              uncheckedChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }],
              setAsideChatIds: [],
              counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
            },
            lastFinished: null,
          },
        });
      });
    },
    createTaskBot: () => {
      startThread.createTaskBot(TASK_ID);
    },
    startFreshThread: () => {
      startThread.startFreshThread(TASK_ID, BOT_ID);
    },
    sideConversationOf: (chatId, chatHostId) =>
      startThread.sideConversationOf(TASK_ID, chatId, chatHostId),
    taskHostId: hostId,
    connectionNegotiatesCreateChat: (minor) => {
      handshake.set("epic.createChat", { major: 1, minor });
    },
    negotiateCreateChat: (negotiatedHostId, minor) => {
      manifests.recordNegotiatedHostManifest(
        negotiatedHostId,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor },
        }),
      );
    },
    startThreadFrom: (messageId, text) => {
      startThread.createBotThread(TASK_ID, BOT_ID, {
        messageId,
        at: 1_000,
        text,
      });
    },
    threadDisplayTitle: startThread.threadDisplayTitle,
    recordBotGreeting: (chatId) => {
      recordChatGreeting({
        chatId,
        taskId: TASK_ID,
        script: "bot",
        at: Date.now(),
        opensInTabId: null,
      });
    },
    putRows: (rows) => {
      const state = epic.store.getState();
      state.applyChatRecords(
        rows.map((row) => row(hostId)),
        state.peekChatIngestSeq(),
      );
    },
    markChatListAnswered: () => {
      epic.store.getState().markChatRecordListAuthoritative();
    },
    openChatTab: (chatId) => {
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: chatId,
        instanceId: `inst-${chatId}`,
        type: "chat",
        name: "Chat",
        hostId,
      });
    },
    acquireSession: (chatId) => {
      const captured: { value: ChatStreamCallbacks | null } = { value: null };
      chatRegistry
        .getChatSessionRegistry()
        .acquire(
          { epicId: TASK_ID, chatId, hostId, scopeKey: SCOPE_KEY },
          (epicId, sessionChatId) =>
            createChatSessionStore({
              environment: CHAT_STORE_TEST_ENVIRONMENT,
              hostId,
              epicId,
              chatId: sessionChatId,
              userId: OWNER_ID,
              onAuthError: null,
              onProviderAuthError: null,
              wakeTransport: null,
              streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
              streamClientFactory: (_epicId, _chatId, callbacks) => {
                captured.value = callbacks;
                return {
                  sendAction: () => undefined,
                  sameTurnSteeringProtocolSupported: () => true,
                  draftBlobBridgeSupported: () => true,
                  requestTranscriptRange: () => undefined,
                  requestResnapshot: () => undefined,
                  close: () => undefined,
                };
              },
            }),
        );
      return {
        loadEmpty: () => {
          const callbacks = captured.value;
          if (callbacks === null) throw new Error("stream never opened");
          const chat: Chat = {
            id: chatId,
            parentId: null,
            userId: OWNER_ID,
            hostId,
            title: "",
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
          callbacks.onConnectionStatus("open", null, null, null);
          callbacks.onSnapshot({
            kind: "snapshot",
            hasBinaryPayload: false,
            epicId: TASK_ID,
            chatId,
            snapshot: {
              chat,
              access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
              queue: { status: "idle", items: [] },
              runStatus: "idle",
              sendWouldQueue: false,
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
        },
      };
    },
    taskChatIds: () => epic.store.getState().chats.allIds.slice(),
    isLiveChat: (chatId) => {
      const chats = epic.store.getState().chats.byId;
      return Object.hasOwn(chats, chatId) && chats[chatId].archivedAt === null;
    },
    chatTabIds: () => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined) return [];
      return collectPanes(tabCanvas.root)
        .flatMap((pane) => pane.tabInstanceIds)
        .flatMap((instanceId) => {
          const ref = tabCanvas.tilesByInstanceId[instanceId];
          return ref !== undefined && ref.type === "chat" ? [ref.id] : [];
        });
    },
    openBotsPaneTab: (chatId) => {
      useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, {
        id: chatId,
        instanceId: `inst-${chatId}`,
        type: "chat",
        name: "Bot",
        hostId,
      });
    },
    closeTask: () => {
      useEpicCanvasStore.getState().closeTab(tabId);
    },
    reopenTask: () => {
      useEpicCanvasStore.getState().resolveTargetTabForEpic(TASK_ID, undefined);
    },
    closeChatTab: (chatId) => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined) throw new Error("the task has no canvas");
      const instanceId = Object.entries(tabCanvas.tilesByInstanceId).find(
        ([, ref]) => ref?.type === "chat" && ref.id === chatId,
      )?.[0];
      if (instanceId === undefined) throw new Error(`no tab for ${chatId}`);
      act(() => {
        closeTaskTile(TASK_ID, tabId, instanceId);
      });
    },
    isTaskOpen: () =>
      useEpicCanvasStore.getState().openTabOrder.includes(tabId),
    isTaskActive: () => useEpicCanvasStore.getState().activeTabId === tabId,
    reportChatMigration: (outcome) => {
      const held = epic.store.getState().chatMigration;
      const result = {
        runId: 1,
        quiet: false,
        outcome,
        reason: outcome === "could-not-finish" ? ("storage" as const) : null,
        // The file may still be old on every outcome but `done`.
        kindlessAreUpdating: outcome !== "done",
        exemptChatIds: [],
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
      };
      act(() => {
        epic.store.setState({
          chatMigration: {
            generation: "generation-1",
            seq: (held.seq ?? 0) + 1,
            result,
            lastFinished: outcome === "updating" ? held.lastFinished : result,
          },
        });
      });
    },
    botsPaneFrontChatId: () => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined) return null;
      const frontInstanceId = findPaneByRole(
        tabCanvas.root,
        "bots",
      )?.activeTabId;
      if (frontInstanceId === undefined || frontInstanceId === null)
        return null;
      const ref = tabCanvas.tilesByInstanceId[frontInstanceId];
      return ref !== undefined && ref.type === "chat" ? ref.id : null;
    },
    mountWatcher: () => {
      const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            epicRegistry.EpicSessionContext.Provider,
            { value: epic },
            createElement(
              epicRegistry.EpicSessionHostClientContext.Provider,
              { value: sessionClient },
              createElement(
                snapshotLoading.SnapshotLoadingContext.Provider,
                { value: { snapshotLoaded: true, snapshotFetchError: null } },
                props.children,
              ),
            ),
          ),
        );
      render(createElement(ChatGreetingWatcher, { epicId: TASK_ID, tabId }), {
        wrapper,
      });
    },
    dispose: () => {
      chatRegistry.getChatSessionRegistry().disposeAll();
      epicRegistry.__getOpenEpicRegistryForTests().disposeAll();
      manifests.resetNegotiatedManifests();
      spineRef.value = null;
    },
  };
}

const booted: App[] = [];

async function boot(createChat: CreateChatAnswer): Promise<App> {
  const app = await bootApp(createChat);
  booted.push(app);
  return app;
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  for (const app of booted.splice(0)) app.dispose();
  localStorage.clear();
  vi.useRealTimers();
});

describe("the thread plus", () => {
  it("two quick clicks on the thread plus make one thread", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startFreshThread();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const threadId = app.createChatRequests[0].chatId;
    expect(app.chatTabIds()).toEqual([threadId]);
    const session = app.acquireSession(threadId);

    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    session.loadEmpty();
    await settle();
    expect(app.chatTabIds()).toEqual([threadId]);
  });

  it("a fresh thread whose tab is closed unused is kept, and the next thread plus makes a new one", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.mountWatcher();
    app.startFreshThread();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const threadId = app.createChatRequests[0].chatId;
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          threadId,
          { parentChatId: BOT_ID, threadOf: BOT_ID, chatKind: "thread" },
          hostId,
        ),
    ]);
    app.acquireSession(threadId).loadEmpty();
    await settle();

    app.closeChatTab(threadId);
    await settle();

    expect(app.archiveRequests).toEqual([]);
    expect(app.isLiveChat(threadId)).toBe(true);

    app.startFreshThread();
    await settle();
    expect(app.createChatRequests).toHaveLength(2);
    expect(app.createChatRequests[1].chatId).not.toBe(threadId);
  });
});

describe("a thread's name", () => {
  it("a thread branched from a message with a sentence is created with that message's name", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const text = "The export fails on Sundays. I traced it to the cron window.";

    app.startThreadFrom("bot-message-1", text);
    await settle();

    expect(app.createChatRequests.map((request) => request.title)).toEqual([
      "The export fails on Sundays",
    ]);
    expect(app.threadDisplayTitle("", text)).toBe(
      "The export fails on Sundays",
    );
  });

  it("a thread branched from a message with no text is created untitled, for its first message to name, and reads New thread until then", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    app.startThreadFrom("bot-message-2", "");
    await settle();

    expect(app.createChatRequests.map((request) => request.title)).toEqual([
      "",
    ]);
    expect(app.threadDisplayTitle("", "")).toBe("New thread");
    expect(app.threadDisplayTitle("", null)).toBe("New thread");
  });
});

describe("a thread the host refuses to make", () => {
  it.each([
    [
      "its chat store cannot hold threads yet",
      "store-not-ready",
      "This task can't hold threads yet.",
    ],
    [
      "its chats are still being updated",
      "task-updating",
      "This task's chats are still being updated. Try again after Traycer restarts on its computer.",
    ],
  ] as const)(
    "when %s, says so in one sentence with nothing to report, and leaves no tab, no thread row and no held click",
    async (_why, refusal, message) => {
      const app = await boot(refusal);
      app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
      const { useDesktopDialogStore } =
        await import("@/stores/dialogs/desktop-dialog-store");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();

      app.startFreshThread();
      await settle();

      expect(app.createChatRequests).toHaveLength(1);
      expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
        message,
      ]);
      expect(app.chatTabIds()).toEqual([]);
      expect(app.taskChatIds()).toEqual([BOT_ID]);

      app.startFreshThread();
      await settle();

      expect(app.createChatRequests).toHaveLength(2);
    },
  );
});

describe("a bot or thread on a task whose own computer runs an older Traycer", () => {
  it("sends no create and says why, for Add a bot and for a thread", async () => {
    const app = await boot("held");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.runOlderTraycerOnTaskHost();
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.createTaskBot();
    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      OLDER_TASK_COMPUTER_NOTICE,
      OLDER_TASK_COMPUTER_NOTICE,
    ]);
    expect(app.taskChatIds()).toEqual([BOT_ID]);
  });
});

describe("a thread asked for under a bot a person may not write to", () => {
  async function errorToasts(): Promise<string[]> {
    const { toast } = await import("sonner");
    return vi
      .mocked(toast.error)
      .mock.calls.map(([text]) =>
        typeof text === "string" ? text : "not text",
      );
  }

  it.each([
    ["a click on New thread", (app: App) => app.startFreshThread()],
    [
      "a thread branched from a bubble",
      (app: App) => app.startThreadFrom("m-1", "a sentence"),
    ],
  ] as const)(
    "%s under a bot named unchecked sends no create and says the not-checked sentence",
    async (_how, start) => {
      const app = await boot("answer");
      app.putRows([
        (hostId) => chatRow(BOT_ID, { chatKind: undefined }, hostId),
      ]);
      app.nameBotUnchecked();
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();

      start(app);
      await settle();

      expect(app.createChatRequests).toEqual([]);
      expect(await errorToasts()).toEqual([
        "We couldn't finish checking this bot. It's read-only for now.",
      ]);
    },
  );

  it("under a bot on another computer that runs an older Traycer sends no create and says the older notice", async () => {
    const app = await boot("answer");
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    app.runOlderTraycerOn(OTHER_HOST_ID);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    expect(await errorToasts()).toEqual([
      "This bot is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    ]);
  });

  it("under a stated bot it starts the thread, as before", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();

    app.startFreshThread();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
    expect(await errorToasts()).toEqual([]);
  });
});

describe("the toast for a task whose chats are still being updated", () => {
  const MESSAGE =
    "This task's chats are still being updated. Try again after Traycer restarts on its computer.";

  /** The id the toast was raised under, which a dismissal must name. */
  async function raisedToastId(): Promise<string | number | undefined> {
    const { toast } = await import("sonner");
    const raised = vi
      .mocked(toast.error)
      .mock.calls.filter(([text]) => text === MESSAGE);
    expect(raised).toHaveLength(1);
    const options: unknown = raised[0][1];
    if (typeof options !== "object" || options === null) return undefined;
    const id: unknown = Reflect.get(options, "id");
    return typeof id === "string" || typeof id === "number" ? id : undefined;
  }

  async function dismissedIds(): Promise<unknown[]> {
    const { toast } = await import("sonner");
    return vi.mocked(toast.dismiss).mock.calls.map(([id]) => id);
  }

  async function refusedOn(hostId: string): Promise<App> {
    const app = await boot("task-updating");
    app.putRows([() => chatRow(BOT_ID, {}, hostId)]);
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    app.startFreshThread();
    await settle();
    expect(app.createChatRequests.map((request) => request.hostId)).toEqual([
      hostId,
    ]);
    return app;
  }

  it("closes when the task reports the chat update finished", async () => {
    const app = await refusedOn("test-host");
    const id = await raisedToastId();
    expect(id).toBeDefined();
    expect(await dismissedIds()).toEqual([]);

    app.reportChatMigration("done");
    await settle();

    expect(await dismissedIds()).toEqual([id]);
  });

  it("stays while the task still reports the file in its old format", async () => {
    const app = await refusedOn("test-host");
    expect(await raisedToastId()).toBeDefined();

    app.reportChatMigration("waiting-for-next-open");
    await settle();

    expect(await dismissedIds()).toEqual([]);
  });

  it("stays when the task reports the update could not finish: the file may still be old", async () => {
    const app = await refusedOn("test-host");
    expect(await raisedToastId()).toBeDefined();

    app.reportChatMigration("could-not-finish");
    await settle();

    expect(await dismissedIds()).toEqual([]);
  });

  it("closes when the task reports a run labelling its chats: the file has stepped", async () => {
    const app = await refusedOn("test-host");
    const id = await raisedToastId();
    expect(id).toBeDefined();

    app.reportChatMigration("updating");
    await settle();

    expect(await dismissedIds()).toEqual([id]);
  });

  it("is not closed by the update of a task's file on another computer", async () => {
    const app = await refusedOn(OTHER_HOST_ID);
    expect(await raisedToastId()).toBeDefined();

    app.reportChatMigration("done");
    await settle();

    expect(await dismissedIds()).toEqual([]);
  });
});

describe("Add a bot", () => {
  it("after a reload, Add a bot while the restored unused bot is loading makes no second bot", async () => {
    const app = await boot("answer");
    app.recordBotGreeting(BOT_ID);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.openChatTab(BOT_ID);
    const session = app.acquireSession(BOT_ID);
    expect(app.chatTabIds()).toEqual([BOT_ID]);

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toEqual([]);
    session.loadEmpty();
    await settle();
    expect(app.chatTabIds()).toEqual([BOT_ID]);
  });

  it("a reload while Add a bot is out leaves no blank bot without a tab", async () => {
    const before = await boot("never");
    before.createTaskBot();
    await settle();
    expect(before.createChatRequests).toHaveLength(1);
    const chatId = before.createChatRequests[0].chatId;

    const after = await boot("never");
    expect(after.tabId).toBe(before.tabId);
    after.putRows([(hostId) => chatRow(chatId, {}, hostId)]);
    after.markChatListAnswered();
    after.mountWatcher();
    await settle();

    expect(after.chatTabIds()).toEqual([chatId]);
  });

  it("a bot asked for before a reload opens in its closed task's bots pane without reopening the task", async () => {
    const before = await boot("never");
    before.createTaskBot();
    await settle();
    const chatId = before.createChatRequests[0].chatId;
    before.closeTask();

    const after = await boot("never");
    expect(after.tabId).toBe(before.tabId);
    expect(after.isTaskOpen()).toBe(false);
    after.putRows([(hostId) => chatRow(chatId, {}, hostId)]);
    after.markChatListAnswered();
    after.mountWatcher();
    await settle();

    expect(after.isTaskOpen()).toBe(false);
    expect(after.isTaskActive()).toBe(false);
    expect(after.botsPaneFrontChatId()).toBe(chatId);
  });
});

describe("createTaskBot (Add a bot)", () => {
  it("keeps the new bot in the bots pane, as its active tab, with the task left open", async () => {
    const app = await boot("held");
    app.openBotsPaneTab("chat-bot-a");

    app.createTaskBot();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const newBotId = app.createChatRequests[0].chatId;
    app.answerCreates();
    await settle();

    expect(app.botsPaneFrontChatId()).toBe(newBotId);
    expect(app.isTaskOpen()).toBe(true);
    expect(app.isTaskActive()).toBe(true);
  });

  it("keeps the task closed when the person closed it before the host answered, and keeps the new bot in it", async () => {
    const app = await boot("held");
    app.openBotsPaneTab("chat-bot-a");

    app.createTaskBot();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const newBotId = app.createChatRequests[0].chatId;
    app.closeTask();
    expect(app.isTaskOpen()).toBe(false);
    app.answerCreates();
    await settle();

    expect(app.isTaskOpen()).toBe(false);
    expect(app.isTaskActive()).toBe(false);
    expect(app.botsPaneFrontChatId()).toBe(newBotId);
  });

  it("a new bot left waiting in a closed task is reused when the task is reopened, and is kept when its tab is closed unused", async () => {
    const app = await boot("held");
    app.openBotsPaneTab("chat-bot-a");
    app.createTaskBot();
    await settle();
    const newBotId = app.createChatRequests[0].chatId;
    app.closeTask();
    app.answerCreates();
    await settle();

    app.reopenTask();
    expect(app.isTaskOpen()).toBe(true);
    app.putRows([(hostId) => chatRow(newBotId, {}, hostId)]);
    app.mountWatcher();
    const session = app.acquireSession(newBotId);
    session.loadEmpty();
    await settle();

    app.createTaskBot();
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    expect(app.botsPaneFrontChatId()).toBe(newBotId);

    app.closeChatTab(newBotId);
    await settle();

    expect(app.archiveRequests).toEqual([]);
    expect(app.isLiveChat(newBotId)).toBe(true);

    app.createTaskBot();
    await settle();
    expect(app.createChatRequests).toHaveLength(2);
  });
});

const THREAD_ID = "thread-start-thread";

describe("sideConversationOf", () => {
  it("a settled bot of the viewer's starts a thread of itself", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it("a thread starts a sibling thread of its bot", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: "thread", threadOf: BOT_ID, parentChatId: BOT_ID },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it("an agent and a chat not in the task are forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) => chatRow("agent-1", { chatKind: "agent" }, hostId),
    ]);

    expect(app.sideConversationOf("agent-1", app.taskHostId)).toEqual({
      kind: "fork",
    });
    expect(app.sideConversationOf("unknown", app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a teammate's bot is forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) =>
        chatRow(BOT_ID, { ownerUserId: "teammate", origin: "foreign" }, hostId),
    ]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a host whose epic.createChat is below 1.6 is forked", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.negotiateCreateChat(app.taskHostId, 5);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a bot a person may not write to is refused with the bot's notice", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, { chatKind: undefined }, hostId)]);
    app.nameBotUnchecked();

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "refused",
      message: "We couldn't finish checking this bot. It's read-only for now.",
    });
  });

  it("a thread with no stated kind and only threadOf is a thread of its bot", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          { chatKind: undefined, threadOf: BOT_ID, parentChatId: BOT_ID },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "thread",
      botChatId: BOT_ID,
    });
  });

  it("an archived bot is forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) => chatRow(BOT_ID, { archived: true, archivedAt: 3 }, hostId),
    ]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a bot that is not settled is forked", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, { pendingMove: true }, hostId)]);

    expect(app.sideConversationOf(BOT_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a teammate's thread of a teammate's bot is forked", async () => {
    const app = await boot("answer");
    app.putRows([
      (hostId) =>
        chatRow(BOT_ID, { ownerUserId: "teammate", origin: "foreign" }, hostId),
      (hostId) =>
        chatRow(
          THREAD_ID,
          {
            ownerUserId: "teammate",
            origin: "foreign",
            chatKind: "thread",
            threadOf: BOT_ID,
            parentChatId: BOT_ID,
          },
          hostId,
        ),
    ]);

    expect(app.sideConversationOf(THREAD_ID, app.taskHostId)).toEqual({
      kind: "fork",
    });
  });

  it("a tile on a host other than the bot's is forked", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    expect(app.sideConversationOf(BOT_ID, OTHER_HOST_ID)).toEqual({
      kind: "fork",
    });
  });
});

describe("reportThreadCreateRefusal", () => {
  async function refusal(
    code: "CHAT_STORE_FEATURE_UNAVAILABLE" | "TASK_UPDATING" | "RPC_ERROR",
  ): Promise<{
    readonly handled: boolean;
    readonly toasts: string[];
  }> {
    const app = await boot("answer");
    const { reportThreadCreateRefusal } =
      await import("@/lib/bots-in-tasks/start-thread");
    const { HostRpcError } =
      await import("@traycer-clients/shared/host-transport/host-messenger");
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    const handled = reportThreadCreateRefusal(
      TASK_ID,
      app.taskHostId,
      new HostRpcError({
        code,
        message: "refused",
        requestId: "r",
        method: "epic.createChat",
        fatalDetails: null,
      }),
    );
    return {
      handled,
      toasts: vi
        .mocked(toast.error)
        .mock.calls.map(([text]) => (typeof text === "string" ? text : "")),
    };
  }

  it("says the task can't hold threads yet", async () => {
    expect(await refusal("CHAT_STORE_FEATURE_UNAVAILABLE")).toEqual({
      handled: true,
      toasts: ["This task can't hold threads yet."],
    });
  });

  it("handles a task whose chats are still being updated", async () => {
    expect(await refusal("TASK_UPDATING")).toEqual({
      handled: true,
      toasts: [TASK_UPDATING_MESSAGE],
    });
  });

  it("leaves any other code to the caller", async () => {
    expect(await refusal("RPC_ERROR")).toEqual({ handled: false, toasts: [] });
  });
});

describe("a thread sent to a computer that has rolled back since it was read", () => {
  async function errorToasts(): Promise<string[]> {
    const { toast } = await import("sonner");
    return vi
      .mocked(toast.error)
      .mock.calls.map(([text]) =>
        typeof text === "string" ? text : "not text",
      );
  }

  it.each([
    ["the bot's +", (app: App) => app.startFreshThread()],
    [
      "a thread branched from a bubble",
      (app: App) => app.startThreadFrom("m-1", "a sentence"),
    ],
  ] as const)(
    "%s sends nothing and says the computer is older, though its cached handshake read 1.6",
    async (_how, start) => {
      const app = await boot("answer");
      app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
      app.connectionNegotiatesCreateChat(5);
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();

      start(app);
      await settle();

      expect(app.createChatRequests).toEqual([]);
      expect(await errorToasts()).toEqual([
        "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.",
      ]);
    },
  );

  it("still adds a bot there: only a thread needs 1.6", async () => {
    const app = await boot("answer");
    app.connectionNegotiatesCreateChat(5);

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
  });
});
