import * as Y from "yjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { isUnknownHost } from "@/lib/host/constants";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { EpicSurface } from "@/components/epic-tabs/epic-surface";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { setTestEffectiveHost } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";

interface FakeStream {
  readonly callbacks: EpicStreamCallbacks;
  readonly epicId: string;
}

/** The jsdom setup file's coreless worker, put back in `afterEach`. */
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

const hostBoundary = vi.hoisted(() => ({
  seenTileHostIds: new Set<string>(),
}));

vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async () => {
    const { BrowserSessionsContext } =
      await import("@/components/epic-canvas/renderers/browser-sessions-context");
    const state: BrowserSessionsState = {
      hostId: "host-test",
      lifecycle: "connecting",
      inventoryReady: false,
      canMaterializeElectron: false,
      remoteDesktopAcceptance: null,
      remoteDesktopPlacementPending: false,
      reopenTabHere: null,
      openTabOnWindow: () => Promise.reject(new Error("not used")),
      prepareOpenTabOnWindow: () => {
        throw new Error("not used");
      },
      connectionGeneration: 0,
      items: [],
      viewports: {},
      setViewport: () => Promise.reject(new Error("not used")),
      reportViewport: () => undefined,
      errorMessage: null,
      retry: () => undefined,
      openTab: () => Promise.reject(new Error("not used")),
      prepareOpenTab: () => {
        throw new Error("not used");
      },
      closeTab: () => Promise.reject(new Error("not used")),
      attachTab: () => Promise.reject(new Error("not used")),
      moveTab: () => Promise.reject(new Error("not used")),
    };
    return {
      BrowserSessionsProvider: (props: { readonly children: ReactNode }) => (
        <BrowserSessionsContext.Provider value={state}>
          {props.children}
        </BrowserSessionsContext.Provider>
      ),
      // Every tile now sits behind the boundary for its own host; this suite
      // has one ambient stream, so it stays a pass-through.
      BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
        props.children,
    };
  },
);

const activeHostEntry = vi.hoisted(() => ({
  hostId: "default-host",
  label: "Default host",
  kind: "mock" as const,
  websocketUrl: "ws://default-host.test/stream",
  version: null,
  transportDialability: "dialable" as const,
}));

const activeHostClient = vi.hoisted(() => {
  const client = {
    // The remote-aware owner identity key (R-1) reads the full active entry, not
    // just its id, so the fake must answer `getActiveHost` too - with the real
    // entry, matching `resolveHostById` below rather than contradicting it.
    getActiveHost: () => activeHostEntry,
    getActiveHostId: () => "default-host",
    getRequestContext: () => null,
    getRequestContextUserId: () => null,
    onChange: () => () => undefined,
    request: () => Promise.resolve({}),
    resolveHostById: (hostId: string) =>
      hostId === activeHostEntry.hostId ? activeHostEntry : null,
    // Redesign P4.2's introduced symbol: `useAddressableHostId` resolves the
    // effective host through an id-pinned requester now that the active slot is
    // gone, so a hand-rolled client that does not answer this throws on the
    // first render that reaches the hook - here, transitively, via the sidebar
    // rail. Added under an explicit grant rather than by the redesign's own sweep so
    // this file keeps one writer; the line belongs to their class and their
    // census, and is attributed there.
    //
    // SELF-RETURNING, and only honestly so because this fixture has exactly ONE
    // host: the requester for `default-host` IS this client. A fixture with a
    // second host would have to resolve per id, and returning `this` would then
    // hand back a client addressing the wrong machine.
    createRequesterForHostId: (): unknown => null,
  };
  client.createRequesterForHostId = () => client;
  return client;
});

// ONE hoisted opener, not a fresh closure per render. This suite is the one
// that hung for over nine minutes — a synchronous render loop
// starves the event loop, so `--testTimeout` cannot fire and the run simply
// stops terminating — and an unstable opener is exactly the dep churn that
// feeds that shape. The mechanism was fixed at its owner (the provider's
// presentation writes are idempotent by value), so this is the fixture no
// longer contradicting the contract of the hook it doubles, not a live fix.
// Full rationale: `lib/registries/__tests__/chat-session-registry.test.ts`.
const hostDirectory = vi.hoisted(() => ({
  findById: (hostId: string) =>
    hostId === activeHostEntry.hostId ? activeHostEntry : null,
  onChange: () => ({ dispose: () => undefined }),
}));

// This fixture drives two independent legacy Epic streams in the workers
// (laneSelection: null). Its inert transport has no open-view control lane.
vi.mock("@/lib/registries/task-presentation", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/task-presentation")
  >()),
  TaskAdmission: undefined,
}));

// This opener REFUSED - "the Epic stream override must prevent socket
// creation" - and that name described a real contract while the stream
// override made `EpicSessionProvider` skip opening a transport. The override is
// gone (a factory built on MAIN cannot cross `postMessage` to a runtime living
// in the worker), the provider opens unconditionally, and a refusing opener now
// fails the file. "No socket in tests" is supplied by the fake instead; the
// suite drives both sessions' streams at the WORKER seam below.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  // No shared session to bring up: both sessions are driven at the worker
  // seam. One function, so the bridge's environment keeps its identity.
  const settleSharedSession = (): Promise<"settled"> =>
    Promise.resolve("settled");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
    useSharedSessionAttempt: () => settleSharedSession,
  };
});

vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

// Spread the real module rather than enumerate the three exports this suite
// overrides: this is a whole-app render, so it reaches host hooks no one
// listed here (`useHostDirectory`, via the panel menu's sweep dialog). An
// enumerating factory does not leave those undefined - Vitest THROWS on the
// access, and the nearest boundary swallows it into a degraded subtree, so
// the suite fails on an unrelated assertion instead of on the missing export.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useAuthService: () => ({
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
    }),
    useHostBinding: () => ({ hostClient: activeHostClient }),
    useHostClient: () => activeHostClient,
    useHostDirectory: () => hostDirectory,
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useAuthService: () => ({
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
    }),
    useHostBinding: () => ({ hostClient: activeHostClient }),
    useHostClient: () => activeHostClient,
    // An `importOriginal` spread hands back the REAL spine hook, which throws
    // outside a provider; `useHostRuntimeClient` is a separate export
    // and must be overridden explicitly.
    useHostRuntimeClient: () => activeHostClient,
    useHostDirectory: () => hostDirectory,
  };
});

// `EpicSessionProvider` resolves its host through the selection authority's
// derived pointer, whose store only a mounted kernel
// bridge writes - no component test mounts one. Seed it with the same id
// `activeHostClient.getActiveHostId()` answers, so both scopes agree.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "default-host",
  useDerivedEffectiveHostId: () => "default-host",
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useRemoteSessionPollReadiness: () => false,
  useHostReachability: (hostId: string) => {
    // `UNKNOWN_HOST_PLACEHOLDER` is the sentinel tab-kind-agnostic callers
    // pass to keep hook order stable across tab kinds - the real hook answers
    // "reachable" for it without consulting the directory. It names no host,
    // so recording it would put a value in `seenTileHostIds` that the
    // isolation assertion below is not about.
    if (!isUnknownHost(hostId)) {
      hostBoundary.seenTileHostIds.add(hostId);
    }
    return { status: "reachable" as const, hostLabel: hostId };
  },
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => ({ data: undefined, fetchStatus: "idle" });
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

vi.mock("@/hooks/agent/use-terminal-tile-bootstrap", () => ({
  TerminalXtermHost: () => null,
  useTerminalTileBootstrap: () => ({
    handle: null,
    createError: null,
    createIsError: false,
    createIsSuccess: false,
    hostHasSession: false,
    hostSessionExited: false,
    reportMeasuredGrid: () => undefined,
    retry: () => undefined,
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-session-recovery", () => ({
  useTerminalSessionRecovery: () => ({
    recoverNonce: 0,
    recoveryExhausted: false,
    onManualReconnect: () => undefined,
    onSessionHealthy: () => undefined,
    onSessionLost: () => undefined,
  }),
}));

const EPIC_A = "epic-a";
const EPIC_B = "epic-b";
const TAB_A = "tab-a";
const TAB_B = "tab-b";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function snapshotMeta(epicId: string): SnapshotMetaEpic {
  const hostDoc = new Y.Doc();
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: `Epic ${epicId}`,
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "test-user",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(hostDoc)),
  };
}

function terminalRef(id: string, hostId: string) {
  return {
    id,
    instanceId: `${id}-instance`,
    type: "terminal" as const,
    name: id,
    titleSource: "manual" as const,
    hostId,
    cwd: "/workspace",
  };
}

function getSurface(tabId: string): HTMLElement {
  const surface = document.querySelector(`[data-epic-surface="${tabId}"]`);
  if (!(surface instanceof HTMLElement)) {
    throw new Error(`expected Epic surface for ${tabId}`);
  }
  return surface;
}

function getSidebarScroller(sidebar: HTMLElement): HTMLElement {
  const scroller = Array.from(sidebar.querySelectorAll("div")).find(
    (element) =>
      element instanceof HTMLElement &&
      element.classList.contains("overflow-auto"),
  );
  if (!(scroller instanceof HTMLElement)) {
    throw new Error("expected the real Epic sidebar scroll container");
  }
  return scroller;
}

function renderTwoEpicSurfaces(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    // What the app mounts above everything: the panel's menu carries the
    // worktree sweep, whose delete stream reads the runner host.
    <RunnerHostProvider
      runnerHost={
        new MockRunnerHost({
          signInUrl: "https://example.com",
          authnBaseUrl: "https://auth.example.com",
          localHost: null,
          hosts: [],
          workspaceFolderPickerPaths: undefined,
          hasLocalHost: undefined,
          traycerCli: undefined,
        })
      }
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <TestRouterProvider>
            {/* What the app mounts once, above every tab: the session
                controller's environment. Sessions belong to open tabs, so a
                surface rendered without it observes a controller that cannot
                build anything. */}
            <EpicSessionControllerBridge />
            <TabSurfaceActivityProvider
              activity={{ visible: true, focused: true }}
            >
              <EpicSurface epicId={EPIC_A} tabId={TAB_A} />
            </TabSurfaceActivityProvider>
            <TabSurfaceActivityProvider
              activity={{ visible: true, focused: false }}
            >
              <EpicSurface epicId={EPIC_B} tabId={TAB_B} />
            </TabSurfaceActivityProvider>
          </TestRouterProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

describe("<EpicSurface /> split isolation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    hostBoundary.seenTileHostIds.clear();
    useAuthStore.getState().setSignedIn(
      {
        userId: "test-user",
        userName: "Test User",
        email: "test@example.com",
      },
      { userId: "test-user", username: "test-user" },
      [],
    );
    // The session controller reads the selection authority's STORE, which
    // only a mounted kernel bridge writes. Seeded with the id the mocked
    // `useEffectiveHostId` answers, so both readers agree.
    setTestEffectiveHost("default-host", true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_A, EPIC_A, "Epic A");
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_B, EPIC_B, "Epic B");
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_A, terminalRef("terminal-a", "tile-host-a"));
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_B, terminalRef("terminal-b", "tile-host-b"));
    __getOpenEpicRegistryForTests().disposeAll();
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    // RESTORED to the jsdom setup file's coreless worker, never nulled: `null`
    // means "use the production constructor", which is `new Worker(new
    // URL(...))` - the one form jsdom cannot execute.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    useAuthStore.getState().setSignedOut();
    useSelectionAuthorityStore.getState().reset();
  });

  it("keeps two live Epic bodies isolated across sessions, sidebars, canvases, hosts, and scrolling", async () => {
    const streams: FakeStream[] = [];
    // A FRESH in-process worker per spawn, which is the whole point in this
    // file: the two Epic surfaces are two sessions, and one helper instance
    // owns one bridge pair and one composition - sharing it would give both
    // sessions the same runtime and quietly defeat the isolation this suite
    // exists to pin. The stream factory itself is unchanged and still
    // accumulates into one `streams` array, exactly as the deleted stream
    // override did when the provider called it once per session.
    __setEpicRuntimeWorkerFactoryForTests(() =>
      createInProcessEpicRuntimeWorker({
        streamClientFactory: (epicId, callbacks) => {
          streams.push({ epicId, callbacks });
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

    renderTwoEpicSurfaces();

    await waitFor(() => {
      expect(streams.map((stream) => stream.epicId).sort()).toEqual([
        EPIC_A,
        EPIC_B,
      ]);
    });

    act(() => {
      streams.forEach((stream) => {
        stream.callbacks.onConnectionStatus("open", null, true, null);
        stream.callbacks.onSnapshot(
          snapshotMeta(stream.epicId),
          Y.encodeStateAsUpdate(new Y.Doc()),
        );
      });
    });

    await waitFor(() => {
      expect(screen.getAllByTestId("tile-canvas")).toHaveLength(2);
      for (const tabId of [TAB_A, TAB_B]) {
        expect(
          within(getSurface(tabId)).getByTestId(/^terminal-tile-/),
        ).toBeDefined();
      }
      expect(hostBoundary.seenTileHostIds).toEqual(
        new Set(["tile-host-a", "tile-host-b"]),
      );
    });

    const firstHandle = __getOpenEpicRegistryForTests().get(EPIC_A);
    const secondHandle = __getOpenEpicRegistryForTests().get(EPIC_B);
    if (firstHandle === null || secondHandle === null) {
      throw new Error("expected both Epic sessions to be live");
    }
    expect(firstHandle).not.toBe(secondHandle);
    expect(firstHandle.store).not.toBe(secondHandle.store);

    await act(async () => {
      await firstHandle.store
        .getState()
        .beginEpicTitleMutation("Only Epic A changed");
      useEpicCanvasStore
        .getState()
        .openTileInTab(TAB_A, terminalRef("terminal-a-second", "tile-host-a"));
    });

    expect(firstHandle.store.getState().epic.title).toBe("Only Epic A changed");
    expect(secondHandle.store.getState().epic.title).toBe("");
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.tilesByInstanceId[
        "terminal-a-second-instance"
      ],
    ).toBeDefined();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_B]?.tilesByInstanceId[
        "terminal-a-second-instance"
      ],
    ).toBeUndefined();

    const surfaceA = getSurface(TAB_A);
    const surfaceB = getSurface(TAB_B);
    const sidebarA = within(surfaceA).getByTestId("epic-sidebar-column");
    const sidebarB = within(surfaceB).getByTestId("epic-sidebar-column");
    const canvasA = within(surfaceA).getByTestId("tile-canvas");
    const canvasB = within(surfaceB).getByTestId("tile-canvas");
    expect(sidebarA.dataset.epicId).toBe(EPIC_A);
    expect(sidebarB.dataset.epicId).toBe(EPIC_B);
    expect(sidebarA).not.toBe(sidebarB);
    expect(canvasA).not.toBe(canvasB);
    expect(screen.queryByTestId(/^tile-error-/)).toBeNull();

    const sidebarScrollerA = getSidebarScroller(sidebarA);
    const sidebarScrollerB = getSidebarScroller(sidebarB);
    sidebarScrollerA.scrollTop = 91;
    sidebarScrollerB.scrollTop = 27;
    expect(sidebarScrollerA).not.toBe(sidebarScrollerB);
    expect(sidebarScrollerA.scrollTop).toBe(91);
    expect(sidebarScrollerB.scrollTop).toBe(27);
  });
});
