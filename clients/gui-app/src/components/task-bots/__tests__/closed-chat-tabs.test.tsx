import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRecordSummaryV18 } from "@traycer/protocol/host/epic/chat-records";
import type { SetChatArchivedRequest } from "@traycer/protocol/host/epic/unary-schemas";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { ClosedChatTabsWatcher } from "@/components/task-bots/closed-chat-tabs";
import {
  SnapshotLoadingContext,
  type SnapshotLoadingContextValue,
} from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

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
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

const TASK_ID = "task-closed-tabs";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "viewer-closed-tabs";
const SCOPE_KEY = "closed-chat-tabs-test";
const RETRY_AFTER_MS = 10_000;

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const MESSAGE: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

function chatRow(
  chatId: string,
  overrides: Partial<ChatRecordSummaryV18>,
): ChatRecordSummaryV18 {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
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
    ...overrides,
  };
}

interface ChatSessionFixture {
  /** The tab's own teardown: the session stays warm in the registry. */
  readonly release: () => void;
  /** The host's first answer: an owned chat with nothing in it. */
  readonly loadEmpty: () => void;
  readonly send: () => { readonly clientActionId: string };
  readonly acceptSend: (clientActionId: string) => void;
}

function openChatSession(chatId: string): ChatSessionFixture {
  const captured: { value: ChatStreamCallbacks | null } = { value: null };
  const handle = getChatSessionRegistry().acquire(
    { epicId: TASK_ID, chatId, hostId: HOST_ID, scopeKey: SCOPE_KEY },
    (epicId, sessionChatId) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: HOST_ID,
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
  const callbacks = (): ChatStreamCallbacks => {
    if (captured.value === null) throw new Error("stream never opened");
    return captured.value;
  };
  const chat: Chat = {
    id: chatId,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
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
  return {
    release: () => {
      getChatSessionRegistry().release(TASK_ID, chatId, HOST_ID);
    },
    loadEmpty: () => {
      callbacks().onConnectionStatus("open", null, null, null);
      callbacks().onSnapshot({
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
    send: () => {
      const action = handle.store.getState().sendMessage({
        content: MESSAGE,
        sender: { type: "user", userId: OWNER_ID },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: MESSAGE, browserAnnotations: [] },
      });
      if (action === null) throw new Error("the send was refused");
      return { clientActionId: action.clientActionId };
    },
    acceptSend: (clientActionId) => {
      callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: TASK_ID,
        chatId,
        clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    },
  };
}

interface Fixture {
  readonly epic: OpenedStoreForTest;
  readonly tabId: string;
  readonly archiveCalls: SetChatArchivedRequest[];
  readonly failArchives: { remaining: number };
  readonly mountWatcher: () => void;
}

let fixture: Fixture;

function createFixture(): Fixture {
  const archiveCalls: SetChatArchivedRequest[] = [];
  const failArchives = { remaining: 0 };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `closed-tabs-${String(archiveCalls.length)}`,
    handlers: {
      "epic.setChatArchived": (request: SetChatArchivedRequest) => {
        archiveCalls.push(request);
        if (failArchives.remaining > 0) {
          failArchives.remaining -= 1;
          throw new HostRpcError({
            code: "RPC_ERROR",
            message: "the host could not archive the chat",
            requestId: "closed-tabs-archive-failed",
            method: "epic.setChatArchived",
            fatalDetails: null,
          });
        }
        return { updated: true, outcome: "applied" as const };
      },
      "epic.listChatRecords": () => ({
        kind: "snapshot" as const,
        publicationRedirectRevision: null,
        listStamp: null,
        chats: [],
      }),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "closed-tabs-token",
    }),
  );
  spineRef.value = spine;
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
  });
  const sessionClient = spine.createRequester(mockLocalHostEntry);
  const epic = newEmptyEpicSession(TASK_ID, HOST_ID);
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  const loaded: SnapshotLoadingContextValue = {
    snapshotLoaded: true,
    snapshotFetchError: null,
  };
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epic}>
        <EpicSessionHostClientContext.Provider value={sessionClient}>
          <SnapshotLoadingContext.Provider value={loaded}>
            {props.children}
          </SnapshotLoadingContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  return {
    epic,
    tabId,
    archiveCalls,
    failArchives,
    mountWatcher: () => {
      render(<ClosedChatTabsWatcher epicId={TASK_ID} tabId={tabId} />, {
        wrapper,
      });
    },
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function putRows(rows: readonly ChatRecordSummaryV18[]): Promise<void> {
  const state = fixture.epic.store.getState();
  state.applyChatRecords(rows, state.peekChatIngestSeq());
  await settle();
}

/** A greeted new bot of this device: in the rows, its tab open in the task's canvas. */
async function openGreetedBot(chatId: string): Promise<string> {
  recordChatGreeting({
    chatId,
    taskId: TASK_ID,
    script: "bot",
    at: Date.now(),
    opensInTabId: null,
  });
  await putRows([chatRow(chatId, {})]);
  const instanceId = `inst-${chatId}`;
  useEpicCanvasStore.getState().openTileInTab(fixture.tabId, {
    id: chatId,
    instanceId,
    type: "chat",
    name: "Bot",
    hostId: HOST_ID,
  });
  return instanceId;
}

function closeTile(instanceId: string): void {
  act(() => {
    closeTaskTile(TASK_ID, fixture.tabId, instanceId);
  });
}

function openChatIds(): string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[fixture.tabId];
  if (canvas === undefined) return [];
  return collectPanes(canvas.root)
    .flatMap((pane) => pane.tabInstanceIds)
    .flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref !== undefined && ref.type === "chat" ? [ref.id] : [];
    });
}

beforeEach(() => {
  vi.useFakeTimers();
  fixture = createFixture();
});

afterEach(() => {
  cleanup();
  getChatSessionRegistry().disposeAll();
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  spineRef.value = null;
  localStorage.clear();
  vi.useRealTimers();
});

describe("a new bot's tab closing", () => {
  it("archives an untouched bot whose conversation is loaded and empty", async () => {
    const instanceId = await openGreetedBot("bot-untouched");
    const session = openChatSession("bot-untouched");
    session.loadEmpty();
    fixture.mountWatcher();
    await settle();

    closeTile(instanceId);
    session.release();
    await settle();

    expect(fixture.archiveCalls).toEqual([
      { epicId: TASK_ID, chatId: "bot-untouched", archived: true },
    ]);
    expect(openChatIds()).toEqual([]);
  });

  it("closing a new bot's tab does not archive it while another window holds a typed, unsent draft for it", async () => {
    const instanceId = await openGreetedBot("bot-typed-elsewhere");
    const session = openChatSession("bot-typed-elsewhere");
    session.loadEmpty();
    fixture.mountWatcher();
    await settle();

    const storageKey = useComposerDraftStore.persist.getOptions().name;
    if (storageKey === undefined) throw new Error("the draft store is unnamed");
    const address = { epicId: TASK_ID, chatId: "bot-typed-elsewhere" };
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(address)]: {
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "half a thought" }],
                  },
                ],
              },
              selection: null,
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    expect(
      isEmptyLandingDraftContent(readComposerDraftSnapshot(address).content),
    ).toBe(true);

    closeTile(instanceId);
    session.release();
    await settle();

    expect(fixture.archiveCalls).toEqual([]);
  });

  it("closing a new bot's tab right after its first message is sent does not archive it", async () => {
    const instanceId = await openGreetedBot("bot-sent");
    const session = openChatSession("bot-sent");
    session.loadEmpty();
    session.send();
    fixture.mountWatcher();
    await settle();

    closeTile(instanceId);
    session.release();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS * 2);

    expect(fixture.archiveCalls).toEqual([]);
  });

  it("closing a new bot's tab after the host accepted its first message but before the transcript shows it does not archive it", async () => {
    const instanceId = await openGreetedBot("bot-accepted");
    const session = openChatSession("bot-accepted");
    session.loadEmpty();
    session.acceptSend(session.send().clientActionId);
    fixture.mountWatcher();
    await settle();

    closeTile(instanceId);
    session.release();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS * 2);

    expect(fixture.archiveCalls).toEqual([]);
  });

  it("closing a new bot's tab before its conversation loads archives it once it loads empty", async () => {
    const instanceId = await openGreetedBot("bot-loading");
    const session = openChatSession("bot-loading");
    fixture.mountWatcher();
    await settle();

    closeTile(instanceId);
    session.release();
    await settle();
    expect(fixture.archiveCalls).toEqual([]);

    session.loadEmpty();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);

    expect(fixture.archiveCalls).toEqual([
      { epicId: TASK_ID, chatId: "bot-loading", archived: true },
    ]);
  });

  it("closing a restored tab before the chat is in the rows archives it once the row arrives", async () => {
    recordChatGreeting({
      chatId: "bot-restored",
      taskId: TASK_ID,
      script: "bot",
      at: Date.now(),
      opensInTabId: null,
    });
    const instanceId = "inst-bot-restored";
    useEpicCanvasStore.getState().openTileInTab(fixture.tabId, {
      id: "bot-restored",
      instanceId,
      type: "chat",
      name: "Bot",
      hostId: HOST_ID,
    });
    const session = openChatSession("bot-restored");
    session.loadEmpty();
    fixture.mountWatcher();
    await settle();

    closeTile(instanceId);
    session.release();
    await settle();
    expect(fixture.archiveCalls).toEqual([]);

    await putRows([chatRow("bot-restored", {})]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);

    expect(fixture.archiveCalls).toEqual([
      { epicId: TASK_ID, chatId: "bot-restored", archived: true },
    ]);
  });

  it("a failed archive is retried", async () => {
    fixture.failArchives.remaining = 1;
    const instanceId = await openGreetedBot("bot-retried");
    const session = openChatSession("bot-retried");
    session.loadEmpty();
    fixture.mountWatcher();
    await settle();

    closeTile(instanceId);
    session.release();
    await settle();
    expect(fixture.archiveCalls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);

    expect(fixture.archiveCalls.at(1)).toEqual({
      epicId: TASK_ID,
      chatId: "bot-retried",
      archived: true,
    });
  });
});
