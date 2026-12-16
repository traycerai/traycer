import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Y from "yjs";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { WirePermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { startSideChat } from "@/lib/commands/actions/start-side-chat";
import { openAskedThread } from "@/lib/bots-in-tasks/start-thread";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { useInitialChatHandoff } from "@/components/epic-canvas/hooks/use-initial-chat-handoff";
import { paneTabRefs } from "@/stores/epics/canvas/actions";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";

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

function makeMeta(
  permissionRole: WirePermissionRole | "supervisor" | null,
): SnapshotMetaEpic {
  // `"supervisor"` stands for a role nothing recognises. It never parses on the
  // wire, so it is handed over the way a decoder that let it through would.
  const meta: SnapshotMetaEpic = {
    schemaVersion: "1.0",
    epicLight:
      permissionRole === null
        ? null
        : {
            id: EPIC_ID,
            title: "New Epic",
            initialUserPrompt: "",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "open",
            createdAt: 0,
            updatedAt: 0,
            createdBy: USER_ID,
            version: "1",
          },
    permissionRole: null,
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
  return Object.assign(meta, { permissionRole });
}

function registerPendingHandoff(): void {
  registerPendingHandoffCreatedAt(Date.now());
}

/**
 * This fixture registers directly at dispatch. Backdating the registration
 * exercises the timeout of a chat that never projects.
 */
function registerPendingHandoffCreatedAt(createdAt: number): void {
  useInitialChatHandoffStore.getState().register({
    ...HANDOFF_SCOPE,
    chatId: CHAT_ID,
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

function seedDocWithChat(doc: Y.Doc, chatId: string): void {
  const epic = doc.getMap("epic");
  const chat = new Y.Map<unknown>();
  chat.set("id", chatId);
  chat.set("userId", USER_ID);
  chat.set("title", "New chat");
  chat.set("parentId", null);
  chat.set("createdAt", 2);
  chat.set("updatedAt", 2);
  chat.set("type", "gui");
  chat.set("messages", new Y.Array());
  const chats = new Y.Map<unknown>();
  chats.set(chatId, chat);
  epic.set("title", "New Epic");
  epic.set("artifacts", new Y.Map());
  epic.set("chats", chats);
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
  let callbacks: EpicStreamCallbacks | null = null;
  /** The jsdom setup file's coreless worker, put back in `afterEach`. */
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    callbacks = null;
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
    // A FRESH helper per spawn, supplied at the WORKER seam: a stream factory
    // built on MAIN cannot cross `postMessage` to a runtime living in the
    // worker, so it goes to the worker's own composition. The factory body is
    // unchanged, and it still records `epic.subscribe` on the same
    // `testState.events` timeline the handoff assertions read.
    __setEpicRuntimeWorkerFactoryForTests(() =>
      createInProcessEpicRuntimeWorker({
        streamClientFactory: (_epicId, nextCallbacks) => {
          testState.events.push("epic.subscribe");
          callbacks = nextCallbacks;
          return {
            applyUpdate: () => undefined,
            awareness: () => undefined,
            applyArtifactRoomUpdate: () => undefined,
            artifactRoomAwareness: () => undefined,
            retryMigration: () => undefined,
            close: () => undefined,
          };
        },
        laneSelection: null,
      }).createWorker(),
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    // RESTORED to the jsdom setup file's coreless worker, never nulled: `null`
    // means "use the production constructor", which is `new Worker(new
    // URL(...))` - the one form jsdom cannot execute.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    __getOpenEpicRegistryForTests().disposeAll();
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

    expect(testState.events).toEqual(["epic.subscribe"]);
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    // Owner snapshot with no chat seeded yet (epic.create's chat write has not
    // projected). The hook eager-opens the tab but must not create a chat.
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(
        makeMeta("owner"),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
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
    expect(testState.events).toEqual(["epic.subscribe"]);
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
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    const donor = new Y.Doc();
    seedDocWithChat(donor, CHAT_ID);
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(makeMeta("owner"), Y.encodeStateAsUpdate(donor));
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

  it("does not advance while the epic is still loading or the snapshot names a role nothing recognises", async () => {
    registerPendingHandoff();
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    const donor = new Y.Doc();
    seedDocWithChat(donor, CHAT_ID);
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      // A role nothing recognises decodes to no role, which is not
      // `epicReady`, so adoption must not advance the handoff.
      epicCallbacks.onSnapshot(
        makeMeta("supervisor"),
        Y.encodeStateAsUpdate(donor),
      );
    });

    await Promise.resolve();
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
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    const donor = new Y.Doc();
    seedDocWithChat(donor, CHAT_ID);
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(
        makeMeta("viewer"),
        Y.encodeStateAsUpdate(donor),
      );
    });

    await waitFor(() => {
      expect(handoffStatus()).toBe("waitingChat");
    });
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
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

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
    const donor = new Y.Doc();
    seedDocWithChat(donor, CHAT_ID);
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(makeMeta("owner"), Y.encodeStateAsUpdate(donor));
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
    registerPendingHandoffCreatedAt(Date.now() - 120_000);
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    // Owner snapshot, live connection, and NO chat in the projection: the
    // epic is ready and the chat still is not there.
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(
        makeMeta("owner"),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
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
    // epic mounts under REAL timers with the connection still closed (the
    // deadline effect gates on `epicReady`, so nothing is armed yet), then the
    // open transition arms the already-expired deadline under FAKE timers, and
    // the replacement lands and the original deadline fires inside one act
    // block - before any effect cleanup can run.
    registerPendingHandoffCreatedAt(Date.now() - 120_000);
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    // Snapshot only - the connection stays closed so `epicReady` holds the
    // deadline back while the session gate settles on real timers. The
    // eager-open of the canvas tab has no readiness gate, so it doubles as the
    // "coordinator is mounted and its effects ran" signal.
    act(() => {
      epicCallbacks.onSnapshot(
        makeMeta("owner"),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
    });
    await waitFor(() => {
      expect(canvasChatTabs().filter((tab) => tab.id === CHAT_ID)).toHaveLength(
        1,
      );
    });
    expect(handoffStatus()).toBe("pending");

    // Arm the expired deadline under fake timers: the open transition re-runs
    // the deadline effect, which sees an already-passed deadline and arms a
    // 0ms timer this test now controls.
    vi.useFakeTimers();
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
    });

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
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;
    act(() => {
      epicCallbacks.onSnapshot(
        makeMeta("owner"),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
      epicCallbacks.onConnectionStatus("open", null, true, null);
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
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;

    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(
        makeMeta("owner"),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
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
    if (callbacks === null) throw new Error("expected epic callbacks");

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
  it("a /btw thread closed while it is being made stays closed when it arrives", async () => {
    const queryClient = renderWithProviders(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <EpicSessionGate fallback={null}>
          <CoordinatorOnly epicId={EPIC_ID} tabId={EPIC_ID} />
        </EpicSessionGate>
      </TestEpicSessionTab>,
    );
    if (callbacks === null) throw new Error("expected epic callbacks");
    const epicCallbacks = callbacks;
    act(() => {
      epicCallbacks.onConnectionStatus("open", null, true, null);
      epicCallbacks.onSnapshot(
        makeMeta("owner"),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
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
        open: (chatId) => {
          openAskedThread({
            taskId: EPIC_ID,
            chatId,
            hostId: HOST_ID,
            ownerUserId: USER_ID,
          });
        },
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
    const donor = new Y.Doc();
    seedDocWithChat(donor, threadId);
    act(() => {
      epicCallbacks.onSnapshot(makeMeta("owner"), Y.encodeStateAsUpdate(donor));
    });
    await waitFor(() => {
      expect(handoffStatus()).toBe("waitingChat");
    });
    expect(threadTabs()).toEqual([]);

    queryClient.clear();
  });
});
