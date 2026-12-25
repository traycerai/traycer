import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneStateSnapshot,
  laneStatusSnapshot,
  laneTask,
  listChatRecords,
  listedChatRecord,
  LIVE_TASK,
  type LanePermissionRole,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { deliverOpeningSend } from "@/lib/sandboxes/opening-send-delivery";
import {
  clearOpeningSends,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { startSideChat } from "@/lib/commands/actions/start-side-chat";
import { openAskedThread } from "@/lib/bots-in-tasks/start-thread";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { useInitialChatHandoff } from "@/components/epic-canvas/hooks/use-initial-chat-handoff";
import { paneTabRefs } from "@/stores/epics/canvas/actions";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  pauseChatCreateProjection,
  type PausedChatCreate,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import { NO_FILES } from "@/lib/composer/message-files";

const EPIC_ID = "epic-initial-chat";
const CHAT_ID = "host-chat";
const USER_ID = "owner-1";
const HOST_ID = "host-test";
const HANDOFF_SCOPE = {
  hostId: HOST_ID,
  userId: USER_ID,
  epicId: EPIC_ID,
};
const HANDOFF_CONTENT = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Start the epic" }],
    },
  ],
} satisfies JsonContent;
const HANDOFF_SETTINGS = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
} satisfies ChatRunSettings;

const testState = vi.hoisted(() => ({
  request: vi.fn((_method: string) => Promise.resolve<unknown>({})),
  events: [] as string[],
  navigateNested: vi.fn(
    (_epicId: string, _tabId: string, prepare: () => unknown) => prepare(),
  ),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => () => undefined,
  };
});

// The handoff's canvas opens are routed through the nested-focus navigation
// boundary. Mocking it to synchronously invoke `prepare()` (mirroring
// `bundle-open-button.test.tsx`) keeps the real canvas-store mutation while
// letting these tests count navigation attempts directly - the observable
// signal for the re-entrant re-open regression (the underlying canvas
// mutation is itself idempotent when the tile is already open, so asserting
// on canvas state alone cannot detect a duplicate open/navigate attempt).
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => testState.navigateNested,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostClient: () => ({
    request: testState.request,
    getActiveHostId: () => HOST_ID,
    getActiveHost: () => null,
  }),
}));

vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => null,
  useHostClient: () => ({
    request: testState.request,
    getActiveHostId: () => HOST_ID,
    getActiveHost: () => null,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// `EpicSessionProvider` opens its own durable transport via this factory, and
// UNCONDITIONALLY now: the stream-factory override that used to short-circuit
// before `openTransport` ran is gone, so a stub that threw here - which was
// this file's shape, safe only because it was never reached - would now fail
// every test. The fake supplies "no socket in tests" at the opener instead.
// What this suite drives the session's stream with is the WORKER factory.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => HOST_ID,
}));

// The epic session reads the authority's effective host directly.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => HOST_ID,
  useDerivedEffectiveHostId: () => HOST_ID,
}));

function CoordinatorOnly(props: {
  readonly epicId: string;
  readonly tabId: string;
}): null {
  useInitialChatHandoff(props.epicId, props.tabId);
  return null;
}

function renderWithProviders(children: ReactNode): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
  return queryClient;
}

function registerPendingHandoff(): void {
  registerPendingHandoffCreatedAt(CHAT_ID, Date.now());
}

/**
 * This fixture registers directly at dispatch. Backdating the registration
 * exercises the timeout of a chat that never projects.
 */
function registerPendingHandoffCreatedAt(
  chatId: string,
  createdAt: number,
): void {
  useInitialChatHandoffStore.getState().register({
    ...HANDOFF_SCOPE,
    chatId,
    content: HANDOFF_CONTENT,
    settings: HANDOFF_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "msg-test",
    clientActionId: "cai-test",
    createdAt,
  });
}

/**
 * The host lists a chat it created: a registry row at revision 1, with the
 * kind the create gave it and, for a thread, the bot it belongs to.
 */
function listChat(
  chatId: string,
  identity:
    | { readonly chatKind: "bot" }
    | { readonly chatKind: "thread"; readonly threadOf: string },
): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected the task's session");
  listChatRecords(handle, [
    {
      ...listedChatRecord({
        chatId,
        title: "New chat",
        parentChatId: identity.chatKind === "thread" ? identity.threadOf : null,
        ownerUserId: USER_ID,
        originHostId: HOST_ID,
        docResident: false,
      }),
      createdAt: 2,
      updatedAt: 2,
      ...identity,
    },
  ]);
}

/** The records answer arrives; the status answer, with the role, has not yet. */
function deliverRecordsLead(lanes: LaneSessionDriver): void {
  lanes.stateCallbacks().onSnapshot(
    laneStateSnapshot({
      authorityEpoch: "epoch-1",
      basis: "cold",
      position: 0,
      title: "New Epic",
      artifactRecords: [],
      deletedArtifacts: [],
      commentThreads: [],
    }),
  );
}

function serveTask(
  lanes: LaneSessionDriver,
  permissionRole: LanePermissionRole,
): void {
  lanes.serve(laneTask({ title: "New Epic", permissionRole }));
}

/** The status and records snapshots, after the lanes have opened. */
function deliverLeadSnapshots(
  lanes: LaneSessionDriver,
  permissionRole: LanePermissionRole,
): void {
  lanes.statusCallbacks().onSnapshot(
    laneStatusSnapshot({
      authorityEpoch: "epoch-1",
      permissionRole,
      deletion: LIVE_TASK,
      chatMigrationGeneration: null,
    }),
    true,
  );
  lanes.stateCallbacks().onSnapshot(
    laneStateSnapshot({
      authorityEpoch: "epoch-1",
      basis: "cold",
      position: 0,
      title: "New Epic",
      artifactRecords: [],
      deletedArtifacts: [],
      commentThreads: [],
    }),
  );
}

function openConnection(lanes: LaneSessionDriver): void {
  lanes.statusCallbacks().onConnectionStatus("open", null, null, null);
  lanes.stateCallbacks().onConnectionStatus("open", null, null, null);
}

function resetCanvasStore(): void {
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    artifactTreeByEpicId: {},
    selfDeletedArtifactIds: new Set<string>(),
    preAckRootCreatesByEpic: {},
    pendingRootCreatesByEpic: {},
  });
  useEpicCanvasStore
    .getState()
    .seedEpic(EPIC_ID, { tabId: EPIC_ID, name: "New Epic" }, []);
}

function handoffStatus(): string | null {
  return (
    Object.values(useInitialChatHandoffStore.getState().handoffs).at(0)
      ?.status ?? null
  );
}

function canvasChatTabs() {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[EPIC_ID];
  if (canvas === undefined) throw new Error("expected seeded epic view canvas");
  return collectPanes(canvas.root).flatMap((group) =>
    paneTabRefs(canvas, group),
  );
}

describe("initial chat handoff route coordinator", () => {
  let driver: LaneSessionDriver | null = null;

  function openedLanes(): LaneSessionDriver {
    if (driver === null) throw new Error("expected the session's lanes");
    return driver;
  }
  /** The jsdom setup file's coreless worker, put back in `afterEach`. */
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    driver = null;
    testState.events.length = 0;
    testState.request.mockClear();
    testState.navigateNested.mockClear();
    testState.request.mockImplementation((method: string) => {
      testState.events.push(method);
      return Promise.resolve({});
    });
    resetCanvasStore();
    useInitialChatHandoffStore.getState().resetForTests();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: USER_ID,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: USER_ID, username: "Owner" },
    });
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    // A FRESH driver per spawn, supplied at the WORKER seam. Its lane open is
    // recorded on the same `testState.events` timeline the handoff assertions
    // read.
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const spawned = createLaneSessionDriver({
        unaries: answeringWorkspaceContext(
          emptyWorkspaceContext({
            epicId: EPIC_ID,
            title: "New Epic",
            permissionRole: "owner",
          }),
        ),
        onLanesOpened: () => {
          testState.events.push("epic lanes open");
        },
      });
      driver = spawned;
      return createInProcessEpicRuntimeWorker(spawned.factories).createWorker();
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    // RESTORED to the jsdom setup file's coreless worker, never nulled: `null`
    // means "use the production constructor", which is `new Worker(new
    // URL(...))` - the one form jsdom cannot execute.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    __getOpenEpicRegistryForTests().disposeAll();
    clearOpeningSends();
    useInitialChatHandoffStore.getState().resetForTests();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    resetCanvasStore();
  });

  it("never fires epic.createChat - the first chat is folded into epic.create", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );

    expect(testState.events).toEqual(["epic lanes open"]);
    const lanes = openedLanes();

    // Owner snapshot with no chat seeded yet (epic.create's chat write has not
    // projected). The hook eager-opens the tab but must not create a chat.
    act(() => {
      serveTask(lanes, "owner");
    });

    await waitFor(() => {
      expect(canvasChatTabs()).toContainEqual(
        expect.objectContaining({
          id: CHAT_ID,
          type: "chat",
          // No chat projected yet (projectedChatTitle null) → the node opens
          // under the name of the chat the handoff makes, a top-level one (a
          // bot): "New bot", never "New chat".
          name: "New bot",
          hostId: HOST_ID,
        }),
      );
    });
    expect(testState.request).not.toHaveBeenCalledWith(
      "epic.createChat",
      expect.anything(),
    );
    expect(testState.events).toEqual(["epic lanes open"]);
    // No chat projected yet → still pending.
    expect(handoffStatus()).toBe("pending");
    queryClient.clear();
  });

  it("advances pending → waitingChat once the folded chat projects", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    act(() => {
      serveTask(lanes, "owner");
      listChat(CHAT_ID, { chatKind: "bot" });
    });

    await waitFor(() => {
      const handoff = Object.values(
        useInitialChatHandoffStore.getState().handoffs,
      ).at(0);
      expect(handoff).toMatchObject({
        status: "waitingChat",
        chatId: CHAT_ID,
        content: HANDOFF_CONTENT,
        settings: HANDOFF_SETTINGS,
      });
    });
    expect(testState.request).not.toHaveBeenCalledWith(
      "epic.createChat",
      expect.anything(),
    );
    expect(canvasChatTabs()).toContainEqual(
      expect.objectContaining({
        id: CHAT_ID,
        type: "chat",
        name: "New chat",
        hostId: HOST_ID,
      }),
    );
    queryClient.clear();
  });

  it("does not advance while the epic is still loading or the snapshot states no role", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    // Live and loaded, the chat listed, the role still pending: the lanes are
    // open and the records answer has landed, the status answer has not.
    act(() => {
      openConnection(lanes);
      deliverRecordsLead(lanes);
      listChat(CHAT_ID, { chatKind: "bot" });
    });
    await waitFor(() => {
      const state = __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.getState();
      expect(state?.chats.byId[CHAT_ID]).toBeDefined();
      expect(state?.snapshotLoaded).toBe(true);
      expect(state?.connectionStatus).toBe("open");
    });
    expect(
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState()
        .permissionRole,
    ).toBeNull();
    await act(async () => {});
    expect(handoffStatus()).toBe("pending");
    queryClient.clear();
  });

  it("advances pending → waitingChat when the snapshot names viewer: a viewer role reads as editor", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    act(() => {
      serveTask(lanes, "viewer");
      listChat(CHAT_ID, { chatKind: "bot" });
    });

    await waitFor(() => {
      expect(handoffStatus()).toBe("waitingChat");
    });
    queryClient.clear();
  });

  it("advances pending → waitingChat when the exact chat projects over an open host transport while cloudSyncStatus is disconnected", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    act(() => {
      openConnection(lanes);
      lanes.statusCallbacks().onSnapshot(
        {
          ...laneStatusSnapshot({
            authorityEpoch: "epoch-1",
            permissionRole: "owner",
            deletion: LIVE_TASK,
            chatMigrationGeneration: null,
          }),
          cloudSyncStatus: "disconnected",
        },
        true,
      );
      deliverRecordsLead(lanes);
      listChat(CHAT_ID, { chatKind: "bot" });
    });

    await waitFor(() => {
      expect(handoffStatus()).toBe("waitingChat");
    });
    const state = __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.getState();
    expect(state?.hostTransportStatus).toBe("open");
    expect(state?.connectionStatus).toBe("connecting");
    queryClient.clear();
  });

  it("latches the active-tile open once per handoffChatId across multiple projection transitions", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    // The coordinator's first transition opens the tile as soon as it
    // mounts (handoffChatId is registered pre-render) - through the
    // injected opener exactly once, via the nested-focus navigation
    // boundary.
    await waitFor(() => {
      expect(testState.navigateNested).toHaveBeenCalledTimes(1);
    });
    expect(testState.navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      EPIC_ID,
      expect.any(Function),
      // `"automatic"`, not the person: this effect re-runs on a reload, so a
      // handoff that opens its tile again on the next page load must not
      // retire an artifact request the route is waiting on in THAT load.
      "automatic",
    );
    expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
      1,
    );

    // Landing the chat's projection drives further transitions of the
    // canvas-handoff effect: the projection itself (projectedChatId /
    // projectedChatTitle change) and the follow-on pending -> waitingChat
    // status advance. Neither may re-open / re-navigate the already-open
    // tile.
    act(() => {
      serveTask(lanes, "owner");
      listChat(CHAT_ID, { chatKind: "bot" });
    });

    await waitFor(() => {
      expect(handoffStatus()).toBe("waitingChat");
    });

    expect(testState.navigateNested).toHaveBeenCalledTimes(1);
    expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
      1,
    );

    queryClient.clear();
  });

  it("stamps the seeded chat's tile with the host the handoff RECORD names, not the window's host", async () => {
    // The handoff's lookup key already ignores the host
    // (`initialChatHandoffKey`), but the tile it opens is stamped with a
    // separately-read host id and carries that binding for life. Read
    // app-wide it stamped a chat created on the landing composer's PLACEMENT
    // host (B, pinned) with whichever host the window had moved to (A). The
    // record's `hostId` is where `epic.create` actually ran, so it wins.
    //
    // Discriminating fixture: every app-wide/effective read in this suite
    // answers HOST_ID; only the record says "host-placement". A hook that
    // stamps from any of those reads turns this red at the hostId assertion.
    useInitialChatHandoffStore.getState().register({
      ...HANDOFF_SCOPE,
      hostId: "host-placement",
      chatId: CHAT_ID,
      content: HANDOFF_CONTENT,
      settings: HANDOFF_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "msg-test",
      clientActionId: "cai-test",
      createdAt: Date.now(),
    });
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
        1,
      );
    });
    const opened = canvasChatTabs().find((tab) => tab.id === CHAT_ID);
    expect(opened?.hostId).toBe("host-placement");
    expect(opened?.hostId).not.toBe(HOST_ID);

    queryClient.clear();
  });

  it("gives up on a folded chat that never projects and releases its pending-create mark", async () => {
    // A create that produced NO chat (a host that dropped the folded seed, or
    // a create that failed after the tab was already eager-opened) leaves this
    // tab around a chat id that exists on no host and in no cloud row. The
    // pending-create mark is what exempts it from the record-liveness sweep in
    // `use-epic-route-synchronization`, so without a deadline that tab is
    // permanent - blank forever, with nothing to load into it.
    registerPendingHandoffCreatedAt(CHAT_ID, Date.now() - 120_000);
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    // Owner snapshot, live connection, and NO chat in the projection: the
    // epic is ready and the chat still is not there.
    act(() => {
      serveTask(lanes, "owner");
    });

    await waitFor(() => {
      expect(handoffStatus()).toBe("failed");
    });
    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().pendingCreateArtifactIds.has(CHAT_ID),
      ).toBe(false);
    });
    // The hook does not close tabs - releasing the mark is what hands the
    // orphan back to the record-liveness sweep.
    expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
      1,
    );
    expect(testState.request).not.toHaveBeenCalledWith(
      "epic.createChat",
      expect.anything(),
    );
    queryClient.clear();
  });

  it("does not fail a handoff that REPLACED the one whose deadline expired", async () => {
    // A second create can re-register under the same {host,user,epic} scope in
    // the gap between the store write and the deadline effect's cleanup - the
    // timer callback is a macrotask, React's effect cleanup lands on commit.
    // The scope-keyed `markFailed` would then kill the replacement's fresh,
    // still-pending handoff. To pin that interleaving deterministically the
    // epic mounts under REAL timers with its lanes open but nothing served
    // (the deadline effect gates on `epicReady`, so nothing is armed yet), then
    // serving the task arms the already-expired deadline under FAKE timers, and
    // the replacement lands and the original deadline fires inside one act
    // block - before any effect cleanup can run.
    registerPendingHandoffCreatedAt(CHAT_ID, Date.now() - 120_000);
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    // The lanes open with nothing served yet - no role, so `epicReady` holds
    // the deadline back while the session settles on real timers. The
    // eager-open of the canvas tab has no readiness gate, so it doubles as the
    // "coordinator is mounted and its effects ran" signal.
    act(() => {
      openConnection(lanes);
    });
    await waitFor(() => {
      expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
        1,
      );
    });
    expect(handoffStatus()).toBe("pending");

    // Arm the expired deadline under fake timers: serving the task re-runs the
    // deadline effect, which sees an already-passed deadline and arms a 0ms
    // timer this test now controls - the only timer the serve arms.
    vi.useFakeTimers();
    act(() => {
      deliverLeadSnapshots(lanes, "owner");
    });
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      useInitialChatHandoffStore.getState().register({
        ...HANDOFF_SCOPE,
        chatId: "host-chat-replacement",
        content: HANDOFF_CONTENT,
        settings: HANDOFF_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: false,
        messageId: "msg-replacement",
        clientActionId: "cai-replacement",
        createdAt: Date.now(),
      });
      // The original deadline fires AFTER the replacement landed but BEFORE
      // React tore the stale effect down (cleanup flushes when act exits).
      vi.runOnlyPendingTimers();
    });

    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs).at(0),
    ).toMatchObject({ status: "pending", chatId: "host-chat-replacement" });
    queryClient.clear();
  });

  it("measures the projection deadline from the create dispatch, not from a press that waited on an upload", async () => {
    // A new task's record is saved at its press (`unsent`) and again at its
    // create, after the deferred upload settles. The host cannot project the
    // chat before the create goes out, so the 60s budget starts there.
    vi.useFakeTimers();
    const pressedAt = Date.now();
    const handoff = {
      ...HANDOFF_SCOPE,
      chatId: CHAT_ID,
      content: HANDOFF_CONTENT,
      settings: HANDOFF_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "msg-test",
      clientActionId: "cai-test",
    };
    useInitialChatHandoffStore
      .getState()
      .register({ ...handoff, createdAt: pressedAt, unsent: true });
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();
    act(() => {
      serveTask(lanes, "owner");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
      1,
    );

    // Ready the whole unsent interval: the budget has not started.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(handoffStatus()).toBe("pending");
    act(() => {
      useInitialChatHandoffStore
        .getState()
        .register({ ...handoff, createdAt: Date.now() });
    });
    expect(handoffStatus()).toBe("pending");

    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(handoffStatus()).toBe("pending");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(handoffStatus()).toBe("failed");
    queryClient.clear();
  });

  it("keeps a blocked action across rehydrate, times projection from retry and leaves a replacement alone", async () => {
    vi.useFakeTimers();
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();
    act(() => {
      serveTask(lanes, "owner");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    function currentHandoff(): InitialChatHandoff {
      const handoff = Object.values(
        useInitialChatHandoffStore.getState().handoffs,
      ).at(0);
      if (handoff === undefined) throw new Error("expected the handoff");
      return handoff;
    }

    function pause(): () => boolean {
      const result: { paused?: PausedChatCreate } = {};
      act(() => {
        result.paused = pauseChatCreateProjection(currentHandoff());
      });
      if (result.paused === undefined) throw new Error("expected a pause");
      return result.paused.resume;
    }

    async function rehydrate(): Promise<void> {
      await act(async () => {
        await useInitialChatHandoffStore.persist.rehydrate();
      });
    }

    const resume = pause();
    await rehydrate();
    expect(currentHandoff().unsent).toBe("file-converting");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(handoffStatus()).toBe("pending");
    const retriedAt = Date.now();
    act(() => {
      expect(resume()).toBe(true);
    });
    await rehydrate();
    expect(currentHandoff().updatedAt).toBe(retriedAt);
    expect(currentHandoff().unsent).toBeUndefined();
    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(handoffStatus()).toBe("pending");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(handoffStatus()).toBe("failed");

    act(() => registerPendingHandoff());
    const oldResume = pause();
    act(() => {
      useInitialChatHandoffStore.getState().register({
        ...HANDOFF_SCOPE,
        chatId: "host-chat-replacement",
        content: HANDOFF_CONTENT,
        settings: HANDOFF_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: false,
        messageId: "msg-replacement",
        clientActionId: "cai-replacement",
        createdAt: Date.now(),
      });
    });

    await rehydrate();
    act(() => {
      expect(oldResume()).toBe(false);
    });
    expect(currentHandoff()).toMatchObject({
      chatId: "host-chat-replacement",
      status: "pending",
    });
    queryClient.clear();
  });

  it("releases the pending-create mark when the handoff leaves this scope", async () => {
    // The handoff can vanish from {host,user,epic} without ever going
    // terminal - consumed elsewhere, signed-out user, a change of serving computer. The
    // mark is this hook's to release; nobody else knows the tile is still
    // exempt from the sweep.
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();

    act(() => {
      serveTask(lanes, "owner");
    });

    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().pendingCreateArtifactIds.has(CHAT_ID),
      ).toBe(true);
    });

    act(() => {
      useInitialChatHandoffStore.getState().consume(HANDOFF_SCOPE);
    });

    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().pendingCreateArtifactIds.has(CHAT_ID),
      ).toBe(false);
    });
    queryClient.clear();
  });

  it("reload-style: ref cleared but tile already in the tab skips a duplicate open", async () => {
    // Simulate a reload: the canvas layout already carries the handoff
    // chat's tile (persisted from a prior session) before this fresh
    // coordinator instance mounts - a fresh mount always starts with a
    // null `openedChatIdRef`.
    useEpicCanvasStore.getState().openTileInTab(EPIC_ID, {
      id: CHAT_ID,
      instanceId: "preexisting-instance",
      type: "chat",
      name: "New chat",
      hostId: HOST_ID,
    });
    registerPendingHandoff();

    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    openedLanes();

    // Wait for the coordinator to mount and its canvas-handoff effect to
    // run at least once - the pending-create mark fires regardless of
    // whether the tile-open guard trips, so it is a reliable "mounted and
    // ran" signal independent of the behavior under test.
    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().pendingCreateArtifactIds.has(CHAT_ID),
      ).toBe(true);
    });

    expect(testState.navigateNested).not.toHaveBeenCalled();
    expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
      1,
    );

    queryClient.clear();
  });
  it("opens the chat beside its opening tile, and delivery then leaves only the chat", async () => {
    const sendId = "send-opening";
    const chatId = pendingSandboxSendChatId(sendId);
    useEpicCanvasStore.getState().openTileInTab(EPIC_ID, {
      id: chatId,
      instanceId: "opening-instance",
      type: "chat-opening",
      name: "New chat",
      hostId: UNKNOWN_HOST_PLACEHOLDER,
    });
    recordOpeningSend({
      sendId,
      epicId: EPIC_ID,
      instanceId: "opening-instance",
      content: HANDOFF_CONTENT,
      settings: HANDOFF_SETTINGS,
      createdAt: 1_000,
      typed: null,
      selection: null,
    });
    registerPendingHandoffCreatedAt(chatId, Date.now());

    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();
    act(() => {
      serveTask(lanes, "owner");
    });

    await waitFor(() => {
      expect(canvasChatTabs().map((tab) => tab.type)).toContain("chat");
    });

    act(() => {
      deliverOpeningSend({ chatId, hostId: HOST_ID, userId: USER_ID });
    });

    expect(canvasChatTabs().map((tab) => tab.type)).toEqual(["chat"]);
    queryClient.clear();
  });

  it("a /btw thread closed while it is being made stays closed when it arrives", async () => {
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    const lanes = openedLanes();
    act(() => {
      serveTask(lanes, "owner");
    });

    // The real action asks the question in a new thread of a bot, and opens
    // the thread where threads open, as the tile does.
    const creates: CreateChatMutationInput[] = [];
    startSideChat({
      epicId: EPIC_ID,
      tabId: EPIC_ID,
      hostId: HOST_ID,
      userId: USER_ID,
      sourceChatId: "bot-1",
      sourceChatTitle: "",
      sourceOwnerUserId: null,
      command: "btw",
      content: HANDOFF_CONTENT,
      files: NO_FILES,
      settings: HANDOFF_SETTINGS,
      accountContext: { type: "PERSONAL" },
      worktreeIntent: null,
      placement: null,
      createChat: (request) => {
        creates.push(request);
      },
      onHistoryUnavailable: () => undefined,
      thread: {
        botChatId: "bot-1",
        open: (chatId, name) => {
          openAskedThread({
            taskId: EPIC_ID,
            chatId,
            hostId: HOST_ID,
            ownerUserId: USER_ID,
            name,
          });
        },
        // Only a bare `/btw` opens its thread once it is made.
        openCreated: () => undefined,
      },
    });
    const create = creates.at(0);
    if (create === undefined) throw new Error("expected the create");
    const threadId = create.chatId;
    const threadTabs = (): string[] =>
      canvasChatTabs().flatMap((tab) => (tab.id === threadId ? [tab.id] : []));
    expect(threadTabs()).toEqual([threadId]);

    // The handoff sees the thread's tab already open, and the person closes it.
    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().pendingCreateArtifactIds.has(threadId),
      ).toBe(true);
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[EPIC_ID];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    const instanceId = Object.entries(canvas.tilesByInstanceId).find(
      ([, ref]) => ref?.id === threadId,
    )?.[0];
    if (instanceId === undefined) throw new Error("expected the thread's tab");
    act(() => {
      closeTaskTile(EPIC_ID, EPIC_ID, instanceId);
    });
    expect(threadTabs()).toEqual([]);

    // The thread arrives in the task: it is not opened again anywhere.
    act(() => {
      listChat(threadId, { chatKind: "thread", threadOf: "bot-1" });
    });
    await waitFor(() => {
      expect(handoffStatus()).toBe("waitingChat");
    });
    expect(threadTabs()).toEqual([]);

    queryClient.clear();
  });
});
