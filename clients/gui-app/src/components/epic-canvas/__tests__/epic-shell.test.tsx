import { moveComputer } from "./computer-move-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EpicSurfaceActiveContext,
  EpicSurfaceArrivingContext,
} from "@/components/epic-tabs/epic-surface-route-context";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as hostRouting from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  ESTABLISHING_DEADLINE_MS,
  HOST_STARTING_BUDGET_MS,
} from "@/lib/host/bounded-load-budgets";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  DEFAULT_ARRANGEMENT,
  type EdgeSide,
  type TabStripPlacement,
} from "@/lib/layout/layout-arrangement";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { resetTileSurfaceEnvironmentRegistryForTesting } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  clearOpeningSends,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { epicStatusSubscribeServerFrameSchemaV13 } from "@traycer/protocol/host/epic/status-subscribe";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

// This window's claim on a tab, which the desktop grants. Absent unless a case
// turns it on, so every other case keeps the browser's unclaimed tab.
const desktopOwnership = vi.hoisted(() => ({ claims: false }));
vi.mock("@/lib/windows/desktop-epic-ownership", () => ({
  setDesktopEpicOwnershipBridge: () => undefined,
  getDesktopEpicOwnershipBridge: () =>
    desktopOwnership.claims ? { windowId: "window-a" } : null,
  claimDesktopEpicOwnership: () => Promise.resolve({ ok: true }),
  releaseDesktopEpicOwnership: () => Promise.resolve(),
  releaseDesktopEpicOwnershipForEpic: () => Promise.resolve(),
}));
// The restored editor's body: the suite asks whether the shell mounts and
// shows it, not what the composer draws.
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: () => <input aria-label="Restored draft" />,
}));

vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: (props: { readonly snapshotLoaded: boolean }) => (
    <div
      data-testid="chat-stream-prewarm"
      data-snapshot-loaded={String(props.snapshotLoaded)}
    />
  ),
}));

// Where the shell mounts it is what is asked here; what it reopens is
// `released-drafts.test.ts`.
const reopened = vi.hoisted(() => vi.fn());
vi.mock("@/components/epic-canvas/hooks/use-reopen-released-drafts", () => ({
  useReopenReleasedDrafts: reopened,
}));

// The task list is a window of the app's, which this suite does not mount.
const taskList = vi.hoisted(() => vi.fn());
vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: taskList,
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

const hostClient = {
  createRequesterForHostId: (hostId: string) => ({
    ...hostClient,
    getActiveHostId: () => hostId,
  }),
  getActiveHostId: () => "host-test",
  getActiveHost: () => null,
  getRequestContextUserId: () => null,
  onChange: () => () => undefined,
  request: vi.fn(() => Promise.resolve({ tasks: [], hasMore: false })),
};

const authService = {
  revalidateCurrentContext: vi.fn(() => Promise.resolve({ kind: "valid" })),
};

interface OpeningDirectory {
  readonly findById: (hostId: string) => object;
  readonly onChange: () => { readonly dispose: () => void };
}
/** Set only by a test whose task opens on a computer the directory names. */
let hostDirectory: OpeningDirectory | null = null;

vi.mock("@/lib/host", () => ({
  useHostClient: () => hostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => hostClient,
  useHostBinding: () => ({ hostClient, directory: hostDirectory }),
  useAuthService: () => authService,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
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

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
    data: undefined,
    variables: undefined,
  }),
}));

vi.mock("@/components/epic-canvas/panels/epic-connection-toasts", () => ({
  EpicConnectionToasts: () => null,
}));

// The live canvas is a stub that still publishes each seeded tile's real
// slot. The loading canvas stays real.
vi.mock(
  "@/components/epic-canvas/canvas/tile-canvas",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/canvas/tile-canvas")
    >()),
    TileCanvas: (props: {
      readonly epicId: string;
      readonly tabId: string;
    }) => {
      const tiles = useEpicCanvasStore(
        (state) => state.canvasByTabId[props.tabId]?.tilesByInstanceId ?? null,
      );
      return (
        <div data-testid="tile-canvas-stub">
          {Object.values(tiles ?? {}).map((node) => {
            if (node === undefined) return null;
            return (
              <TileSurfaceSlot
                key={node.instanceId}
                node={node}
                epicId={props.epicId}
                paneId="restored-pane"
                viewTabId={props.tabId}
                tabSelected
                canvasPaneActive
              />
            );
          })}
        </div>
      );
    },
  }),
);

// A marker for the pane's `resources.subscribe` lease: the suite asks only
// whether the shell holds one, not what the stream does.
vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: (props: { readonly epicId: string }) => (
    <div data-testid="resources-fallback" data-epic-id={props.epicId} />
  ),
}));

// A marker for what cancels a dashboard request taken out of its draft: the
// suite asks only when the shell holds it.
vi.mock(
  "@/components/factory-dashboard/changes/dashboard-drafted-requests",
  () => ({
    DashboardDraftedRequests: () => <div data-testid="drafted-requests" />,
  }),
);

const EPIC_ID = "epic-shell";
const TAB_ID = "epic-shell-tab";

/**
 * What was installed before this suite's worker, so `afterEach` can put it
 * back. NEVER `null`: the jsdom setup file installs a coreless worker for every
 * suite, and `null` means "use the production constructor" - the one form
 * (`new Worker(new URL(...))`) jsdom cannot execute.
 */
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

/**
 * Installs a worker whose status and records lanes the test serves. A FRESH
 * composition per spawn: one instance owns one bridge pair, so a shared one
 * would hand a re-acquired session a pipe its predecessor severed.
 */
function installControlledFactory(): LaneSessionDriver {
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  const driver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext({
      ...emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Live Epic",
        permissionRole: "editor",
      }),
      repos: [
        {
          task: null,
          repoIdentifier: { owner: "traycer", repo: "cached-repo" },
          createdAt: 0,
          createdBy: "u",
        },
      ],
    }),
    onLanesOpened: null,
  });
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker(driver.factories).createWorker(),
  );
  return driver;
}

/** Serves the task once the session has opened both lanes. */
async function serveEpic(
  controlled: LaneSessionDriver,
  title: string,
): Promise<void> {
  await waitFor(() => {
    controlled.statusCallbacks();
    controlled.stateCallbacks();
  });
  act(() => {
    controlled.serve(laneTask({ title }));
  });
}

/** The host revokes the viewer's access on the status lane. */
function revokeAccess(controlled: LaneSessionDriver): void {
  const frame = epicStatusSubscribeServerFrameSchemaV13.parse({
    kind: "permissionChanged",
    hasBinaryPayload: false,
    authorityEpoch: "epoch-1",
    securityEpoch: 2,
    permissionRole: null,
  });
  if (frame.kind !== "permissionChanged") {
    throw new Error("expected a permission change");
  }
  act(() => controlled.statusCallbacks().onTransition(frame, true));
  // The explicit revocation, not only the security reset that clears the role:
  // the session reports its access lost.
  expect(
    __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState().accessLost,
  ).toBe(true);
}

function renderShell(queryClient: QueryClient) {
  return render(shell(queryClient));
}

function shell(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          <EpicSurfaceActiveContext value>
            <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
          </EpicSurfaceActiveContext>
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/**
 * `EpicSessionProvider` provides its OWN `EpicSessionPresentationContext`
 * value internally, wrapped around its children (between the real
 * `EpicSessionContext.Provider` and whatever is passed in) - so overriding
 * the presentation for a test means re-providing the context BETWEEN the
 * provider and `EpicShell`, not around the provider itself: the nearer
 * provider to the consumer wins. This keeps `EpicSessionContext` (and
 * therefore `useMaybeOpenEpicHandle()`) driven by the real provider/registry
 * machinery - a genuine session handle - while letting the test dictate the
 * `failed` / `ready` shape `EpicShell` reads via `use(...)`.
 */
function renderShellWithPresentation(
  queryClient: QueryClient,
  initial: EpicSessionPresentation,
) {
  const shell = (presentation: EpicSessionPresentation) => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          <EpicSessionPresentationContext.Provider value={presentation}>
            <EpicSurfaceActiveContext value>
              <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
            </EpicSurfaceActiveContext>
          </EpicSessionPresentationContext.Provider>
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(shell(initial));
  return (presentation: EpicSessionPresentation) =>
    view.rerender(shell(presentation));
}

function buildPresentation(state: {
  readonly kind: EpicSessionPresentation["kind"];
  readonly targetHostId: string | null;
  readonly originalHostId: string | null;
}): EpicSessionPresentation {
  return {
    ...state,
    retry: vi.fn(),
    openOnOriginalHost: vi.fn(),
  };
}

/**
 * `data-session-ready` on the shell root is computed from
 * `useMaybeOpenEpicHandle() !== null` directly in `EpicShell`, ABOVE and
 * OUTSIDE `EpicSessionGate` - so it flips to `"true"` in the exact same
 * commit that the gate resolves to its children arm, regardless of which
 * component that arm goes on to render. That independence is deliberate:
 * `tile-canvas-stub` (the readiness signal the other tests in this file use)
 * only renders from INSIDE `EpicShellSessionBody`, which is exactly
 * the component the `failed`-presentation defect swapped out - so gating on
 * the pill there would time out on the very regression this suite exists to
 * catch, never reaching the canvas-survival assertion at all.
 */
async function waitForSessionReady(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("epic-shell").dataset.sessionReady).toBe("true");
  });
}

function placeArrangement(patch: {
  readonly tabStripPlacement: TabStripPlacement;
  readonly sidebarSide: EdgeSide;
}): void {
  useLayoutStore.setState({
    arrangement: { ...DEFAULT_ARRANGEMENT, ...patch },
  });
}

function canvasFrame(): HTMLElement {
  const frame = screen
    .getByTestId("tile-canvas-loading")
    .closest("[data-epic-canvas-frame]");
  if (frame === null) throw new Error("canvas frame not rendered");
  return frame as HTMLElement;
}

describe("<EpicShell />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    useLayoutStore.setState({ arrangement: DEFAULT_ARRANGEMENT });
  });

  afterEach(() => {
    cleanup();
    hostDirectory = null;
    __getOpenEpicRegistryForTests().disposeAll();
    // RESTORED, not nulled - see `previousWorkerFactory`.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    useLayoutStore.setState({ arrangement: DEFAULT_ARRANGEMENT });
  });

  // No platform branch: the chips lease the epic's own stream wherever they
  // draw, so every shell's pane holds only the old-host fallback.
  it.each([false, true])(
    "holds only the old-host fallback lease (installed app: %s)",
    async (mobileApp) => {
      setMobileApp(mobileApp);
      try {
        installControlledFactory();
        const queryClient = new QueryClient();
        renderShell(queryClient);
        await waitForSessionReady();

        expect(
          screen.getByTestId("resources-fallback").getAttribute("data-epic-id"),
        ).toBe(EPIC_ID);
        queryClient.clear();
      } finally {
        setMobileApp(false);
      }
    },
  );

  it.each([
    { shell: "outside the website", web: false },
    { shell: "on the website", web: true },
  ])(
    "reopens released drafts on the website only ($shell)",
    async ({ web }) => {
      setWebApp(web);
      onTestFinished(() => setWebApp(false));
      reopened.mockClear();
      installControlledFactory();
      const queryClient = new QueryClient();
      renderShell(queryClient);
      await waitForSessionReady();

      if (web) {
        expect(reopened).toHaveBeenCalledWith(
          expect.objectContaining({
            epicId: EPIC_ID,
            tabId: TAB_ID,
            active: true,
          }),
        );
      } else {
        expect(reopened).not.toHaveBeenCalled();
      }
      queryClient.clear();
    },
  );
  it("watches the drafts' dashboard requests of an open task that is not in front", async () => {
    installControlledFactory();
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
            <EpicSurfaceActiveContext value={false}>
              <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
            </EpicSurfaceActiveContext>
          </TestEpicSessionTab>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await waitForSessionReady();

    expect(screen.getByTestId("drafted-requests")).toBeDefined();
    queryClient.clear();
  });

  describe("restoring a task before a server is selected", () => {
    beforeEach(() => {
      vi.spyOn(hostRouting, "readProcessHostRpcTierPlan").mockReturnValue(
        hostRouting.createHostRpcTierPlan(poolEntry),
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    function restoreTask() {
      const authority = mountTestSelectionAuthority({
        hosts: [],
        discovery: "pending",
        pool: "offline",
      });
      const lanes = installControlledFactory();
      renderShell(
        new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } }),
      );
      return { authority, lanes };
    }

    it("shows a quiet loading line through discovery and opens on Traycer cloud without Retry", async () => {
      const { authority, lanes } = restoreTask();
      expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
      expect(screen.getByText("Loading task…")).toBeTruthy();
      act(() => {
        authority.publishFleet([], null);
      });
      expect(authority.snapshot().noPeerPresentation).toBe("connecting");
      expect(screen.getByText("Loading task…")).toBeTruthy();
      expect(screen.queryByTestId("brand-entrance-mark-shimmer")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

      act(() => {
        authority.openPool();
      });
      await serveEpic(lanes, "Restored task");
      await waitForSessionReady();
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)?.hostId).toBe(
        POOL_HOST_ID,
      );
      expect(screen.queryByText("Loading task…")).toBeNull();
      expect(screen.getByTestId("tile-canvas-stub")).toBeTruthy();
    });

    it("offers Retry when the authority reports offline", () => {
      const { authority } = restoreTask();
      act(() => {
        authority.publishFleet([], null);
      });
      expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
      act(() => {
        authority.advance(HOST_STARTING_BUDGET_MS);
      });
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(screen.queryByText("Loading task…")).toBeNull();
    });

    it("keeps one deadline across discovery and connecting, then accepts Retry", () => {
      vi.useFakeTimers();
      const { authority } = restoreTask();
      act(() => {
        vi.advanceTimersByTime(ESTABLISHING_DEADLINE_MS - 1);
        authority.publishFleet([], null);
      });
      expect(screen.getByText("Loading task…")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(screen.getByText("Loading task…")).toBeTruthy();
    });
  });

  it("renders the stable shell frame while the session is not ready", () => {
    render(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );

    const shell = screen.getByTestId("epic-shell");
    const canvas = screen.getByTestId("tile-canvas-loading");
    expect(shell.dataset.sessionReady).toBe("false");
    expect(shell.className).not.toContain("rounded-r-lg");
    expect(canvas.className).not.toContain("rounded-t-lg");
    // The content sheet owns the border; a second one here doubles it.
    expect(canvas.className).not.toMatch(/\bborder\b/);
    expect(screen.queryByTestId("epic-session-loading")).toBeNull();
    expect(screen.queryByTestId("chat-stream-prewarm")).toBeNull();
  });

  it.each([
    ["draws its canvas for the opening this window holds", true],
    ["stays on the loading view for an opening it has no record of", false],
  ])("before the session is ready, %s", (_name, recorded) => {
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [TAB_ID]: {
          root: pane("opening-pane", ["opening-tile"]),
          activePaneId: "opening-pane",
          tilesByInstanceId: {
            "opening-tile": {
              type: "chat-opening",
              id: "opening-chat",
              instanceId: "opening-tile",
              name: "New chat",
              hostId: UNKNOWN_HOST_PLACEHOLDER,
            },
          },
          sizesByGroupId: {},
        },
      },
    });
    if (recorded)
      recordOpeningSend({
        sendId: "send-opening",
        epicId: EPIC_ID,
        instanceId: "opening-tile",
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        createdAt: 1_000,
        typed: null,
        selection: null,
      });
    try {
      render(
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>,
      );

      expect(screen.queryByTestId("tile-canvas-stub") !== null).toBe(recorded);
      expect(screen.queryByTestId("tile-canvas-loading") !== null).toBe(
        !recorded,
      );
    } finally {
      clearOpeningSends();
      useEpicCanvasStore.setState({ canvasByTabId: {} });
    }
  });

  function openingLocalTask(): EpicSessionPresentation {
    hostDirectory = {
      findById: (hostId) => ({ hostId, kind: "local" }),
      onChange: () => ({ dispose: () => undefined }),
    };
    return {
      ...buildPresentation({
        kind: "establishing",
        targetHostId: "host-test",
        originalHostId: null,
      }),
      desktopOwnershipClaimed: true,
    };
  }

  it("stops prewarming an opening task on this computer when it loses focus", () => {
    const opening = openingLocalTask();
    const shell = <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />;
    const surface = (active: boolean) => (
      <EpicSessionPresentationContext.Provider value={opening}>
        <EpicSurfaceActiveContext value={active}>
          {shell}
        </EpicSurfaceActiveContext>
      </EpicSessionPresentationContext.Provider>
    );
    const { rerender } = render(surface(false));
    expect(screen.queryByTestId("chat-stream-prewarm")).toBeNull();

    rerender(surface(true));
    expect(screen.queryByTestId("chat-stream-prewarm")).not.toBeNull();

    rerender(surface(false));
    expect(screen.queryByTestId("chat-stream-prewarm")).toBeNull();
  });

  it("prewarms the selected chat before the snapshot when the route matches late", async () => {
    const controlled = installControlledFactory();
    const client = new QueryClient();
    const opening = openingLocalTask();
    const surface = (arriving: boolean) => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
            <EpicSessionPresentationContext value={opening}>
              <EpicSurfaceActiveContext value={!arriving}>
                <EpicSurfaceArrivingContext value={arriving}>
                  <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
                </EpicSurfaceArrivingContext>
              </EpicSurfaceActiveContext>
            </EpicSessionPresentationContext>
          </TestEpicSessionTab>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(surface(true));
    expect(screen.getByTestId("epic-shell").dataset.sessionReady).toBe("false");
    const lease = screen.getByTestId("chat-stream-prewarm");
    expect(lease.dataset.snapshotLoaded).toBe("false");

    await waitForSessionReady();
    await serveEpic(controlled, "Live Epic");
    await waitFor(() => expect(lease.dataset.snapshotLoaded).toBe("true"));
    rerender(surface(false));
    expect(screen.getByTestId("chat-stream-prewarm")).toBe(lease);
    client.clear();
  });

  it("starts the canvas at the top of its column, with no row above it", () => {
    render(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );

    expect(screen.queryByTestId("epic-shell-status-row")).toBeNull();
    const frame = canvasFrame();
    expect(frame.parentElement?.firstElementChild).toBe(frame);
  });

  it("starts the canvas at the top of its column, with no row above it, once the session is ready and its snapshot has loaded", async () => {
    const controlled = installControlledFactory();
    renderShell(new QueryClient());
    await waitForSessionReady();
    await serveEpic(controlled, "Live Epic");
    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });

    expect(screen.queryByTestId("epic-shell-status-row")).toBeNull();
    const frame = screen
      .getByTestId("tile-canvas-stub")
      .closest("[data-epic-canvas-frame]");
    expect(frame?.parentElement?.firstElementChild).toBe(frame);
  });

  it("is canvas-only: the sidebar is hoisted out of the keep-alive pane", () => {
    render(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );

    expect(screen.queryByTestId("epic-sidebar")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-rail")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-column")).toBeNull();
  });

  it("omits the duplicated epic title from the shell header once the snapshot arrives", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient);

    await serveEpic(controlled, "Live Epic");

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(screen.queryByTestId("epic-shell-title")).toBeNull();
    expect(screen.queryByText("Live Epic")).toBeNull();

    queryClient.clear();
  });

  it("renders the session body without a snapshot while withholding title content", async () => {
    installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient);

    // The session handle publishes on a MICROTASK - `EpicSessionProvider` must
    // not hand it to consumers inside the commit that acquired it - so the
    // body arrives one tick after render rather than synchronously. The title
    // content, gated on a snapshot that never comes, must never arrive at all;
    // asserting its absence AFTER the body settles is the stronger order.
    await waitFor(() => {
      expect(screen.getByTestId("tile-canvas-stub")).not.toBeNull();
    });
    expect(screen.queryByTestId("epic-shell-title-skeleton")).toBeNull();
    expect(screen.queryByText(EPIC_ID)).toBeNull();

    queryClient.clear();
  });

  it("keeps chat stream prewarm mounted through the snapshot for tile handoff", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient);
    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("false");
    });

    await serveEpic(controlled, "Prewarmed Epic");

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(screen.getByTestId("tile-canvas-stub")).not.toBeNull();

    queryClient.clear();
  });

  it("keeps the open-in-editor control out of the shell header", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient);

    await serveEpic(controlled, "Epic With Folder");

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(screen.queryByTestId("epic-open-button")).toBeNull();

    queryClient.clear();
  });

  it("no longer renders an in-place access-lost banner on revoke (eject is coordinator-owned)", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient);

    await serveEpic(controlled, "Hidden Epic");
    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });

    revokeAccess(controlled);

    // The shell does not swap in a banner/pill on revoke anymore -
    // EpicAccessCoordinator (mounted app-level, not in this isolated test)
    // force-closes the tab instead. The body keeps rendering until then.
    await waitFor(() => {
      expect(screen.getByTestId("tile-canvas-stub")).not.toBeNull();
    });
    expect(screen.queryByTestId("epic-access-lost")).toBeNull();
    expect(screen.queryByTestId("epic-access-lost-pill")).toBeNull();

    queryClient.clear();
  });

  describe("EpicSessionGate resolved arm: `failed` presentation over a live session", () => {
    // The two arms below cover the two shapes `kind: "failed"` arrives in -
    // a null `targetHostId` (the ∅-host arm) and a named one (the
    // establishing-deadline arm). Which condition in `epic-session-provider.tsx`
    // produces which is NOT this suite's concern - established there, by
    // reading `presentGap` and the `deadline` callback in the acquire effect.
    // This suite only asserts on what `EpicShell` RENDERS for each shape, and
    // both shapes must render identically: neither trigger disposes the
    // current session (see the doc comment at `EpicShell`'s `EpicSessionGate`
    // call site), so the gate stays resolved through both and the body below
    // still has a session to render.

    it("shows one refusal when a move is followed by the task handoff deadline", async () => {
      const previous = useAuthStore.getState().contextMetadata;
      useAuthStore.setState({
        contextMetadata: { userId: "owner-1", username: "Owner" },
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      try {
        const driver = installControlledFactory();
        const repoint = renderShellWithPresentation(
          client,
          buildPresentation({
            kind: "ready",
            targetHostId: "host-test",
            originalHostId: null,
          }),
        );
        await serveEpic(driver, "Task on Atlas");
        await waitForSessionReady();
        const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
        if (!handle) throw new Error("Task did not open");
        const finish = moveComputer("host-test", "owner-1", "team");
        act(() =>
          handle.store.setState({ hostTransportStatus: "reconnecting" }),
        );
        finish();
        expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
        act(() =>
          handle.store.setState({
            snapshotFetchError: {
              code: "FORBIDDEN",
              message: "old task id",
              upgradeGuidance: null,
            },
            hostTransportStatus: "closed",
            snapshotLoaded: false,
          }),
        );
        const refusal = screen.getByText(
          "You no longer have access to this task.",
        );
        repoint(
          buildPresentation({
            kind: "failed",
            targetHostId: null,
            originalHostId: "host-test",
          }),
        );
        expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
        expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(
          screen.getByText("You no longer have access to this task."),
        ).toBe(refusal);
        const back = moveComputer("host-test", "owner-1", "personal");
        back();
        expect(
          screen.queryByText("You no longer have access to this task."),
        ).toBeNull();
        act(() => {
          driver.serve(laneTask({ title: "Returned task" }));
        });
        expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
        expect(screen.queryByText("Moving to Personal…")).toBeNull();
        expect(
          screen.getByTestId("tile-canvas-stub").closest("[inert]"),
        ).toBeNull();
      } finally {
        cleanup();
        useAuthStore.setState({ contextMetadata: previous });
        client.clear();
      }
    });

    it.each(["failed", "ready"] as const)(
      "offers read-only Retry after a minute without a new task answer (%s)",
      async (kind) => {
        const previous = useAuthStore.getState().contextMetadata;
        useAuthStore.setState({
          contextMetadata: { userId: "owner-1", username: "Owner" },
        });
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        try {
          const driver = installControlledFactory();
          const presentation = buildPresentation({
            kind,
            targetHostId: "host-test",
            originalHostId: null,
          });
          renderShellWithPresentation(client, presentation);
          await serveEpic(driver, "Task on Atlas");
          await waitForSessionReady();
          const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
          if (!handle) throw new Error("Task did not open");
          vi.useFakeTimers();
          act(() =>
            handle.store.setState({
              hostTransportStatus: "closed",
              snapshotLoaded: false,
              snapshotFetchError:
                kind === "failed"
                  ? {
                      code: "FORBIDDEN",
                      message: "Old refusal",
                      upgradeGuidance: null,
                    }
                  : null,
            }),
          );
          const back = moveComputer("host-test", "owner-1", "personal");
          act(() => {
            vi.advanceTimersByTime(2000);
          });
          back();
          act(() => {
            vi.advanceTimersByTime(57999);
          });
          expect(screen.getByText("Moving to Personal…")).toBeTruthy();
          expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
          act(() => {
            vi.advanceTimersByTime(1);
          });
          expect(screen.queryByText("Moving to Personal…")).toBeNull();
          expect(
            screen.queryByText("You no longer have access to this task."),
          ).toBeNull();
          expect(screen.getByTestId("epic-repoint-failure")).toBeTruthy();
          expect(
            screen.getByTestId("tile-canvas-stub").closest("[inert]"),
          ).not.toBeNull();
          fireEvent.click(screen.getByRole("button", { name: "Retry" }));
          expect(presentation.retry).toHaveBeenCalledOnce();
          act(() => {
            driver.serve(laneTask({ title: "Returned task" }));
          });
          expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
          expect(
            screen.getByTestId("tile-canvas-stub").closest("[inert]"),
          ).toBeNull();
        } finally {
          cleanup();
          vi.useRealTimers();
          useAuthStore.setState({ contextMetadata: previous });
          client.clear();
        }
      },
    );

    it("does not replay the previous task refusal while the returning computer reconnects", async () => {
      const previous = useAuthStore.getState().contextMetadata;
      useAuthStore.setState({
        contextMetadata: { userId: "owner-1", username: "Owner" },
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      try {
        const driver = installControlledFactory();
        renderShellWithPresentation(
          client,
          buildPresentation({
            kind: "ready",
            targetHostId: "host-test",
            originalHostId: null,
          }),
        );
        await serveEpic(driver, "Task on Atlas");
        await waitForSessionReady();
        const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
        if (!handle) throw new Error("Task did not open");
        act(() =>
          handle.store.setState({
            snapshotFetchError: {
              code: "FORBIDDEN",
              message: "Old refusal",
              upgradeGuidance: null,
            },
            hostTransportStatus: "closed",
            snapshotLoaded: false,
          }),
        );
        const finish = moveComputer("host-test", "owner-1", "personal");
        finish();
        expect(screen.getByText("Moving to Personal…")).toBeTruthy();
        expect(screen.queryByText("Old refusal")).toBeNull();
        act(() =>
          handle.store.setState({
            snapshotFetchError: null,
            hostTransportStatus: "reconnecting",
          }),
        );
        expect(screen.getByText("Moving to Personal…")).toBeTruthy();
        act(() => {
          driver.serve(laneTask({ title: "Returned task" }));
        });
        expect(screen.queryByText("Moving to Personal…")).toBeNull();
        expect(
          screen.getByTestId("tile-canvas-stub").closest("[inert]"),
        ).toBeNull();
      } finally {
        cleanup();
        useAuthStore.setState({ contextMetadata: previous });
        client.clear();
      }
    });

    it("holds a loaded task across the missing-host failure while its computer moves", async () => {
      const previous = useAuthStore.getState().contextMetadata;
      useAuthStore.setState({
        contextMetadata: { userId: "owner-1", username: "Owner" },
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      try {
        const driver = installControlledFactory();
        const repoint = renderShellWithPresentation(
          client,
          buildPresentation({
            kind: "ready",
            targetHostId: "host-test",
            originalHostId: null,
          }),
        );
        await serveEpic(driver, "Task on Atlas");
        await waitForSessionReady();
        const canvas = screen.getByTestId("tile-canvas-stub");
        const finish = moveComputer("host-test", "owner-1", "team");
        repoint(
          buildPresentation({
            kind: "failed",
            targetHostId: null,
            originalHostId: "host-test",
          }),
        );
        expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
        expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
        expect(screen.getByTestId("tile-canvas-stub")).toBe(canvas);
        expect(canvas.closest("[inert]")).not.toBeNull();
        finish();
        // The pre-move open snapshot is still on screen. Only a new answer
        // from this task can end the hold after placement.
        expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
        expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();
        expect(screen.getByTestId("tile-canvas-stub")).toBe(canvas);
      } finally {
        cleanup();
        useAuthStore.setState({ contextMetadata: previous });
        client.clear();
      }
    });

    it("positive control: a `ready` presentation renders the canvas with no failure card - proves the harness reaches the gate's resolved arm and can render a canvas at all", async () => {
      installControlledFactory();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 60_000,
          },
        },
      });

      renderShellWithPresentation(
        queryClient,
        buildPresentation({
          kind: "ready",
          targetHostId: "host-a",
          originalHostId: null,
        }),
      );

      // Proves the harness actually reaches the gate's resolved arm and can
      // render a canvas at all - without this, the survival assertions in
      // the two arms below could be passing against a tree that never had a
      // canvas to begin with.
      await waitForSessionReady();

      expect(screen.queryByTestId("tile-canvas-stub")).not.toBeNull();
      expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();

      queryClient.clear();
    });

    it("the ∅-host failure trigger keeps the canvas mounted, read-only, under the failure card", async () => {
      installControlledFactory();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 60_000,
          },
        },
      });

      renderShellWithPresentation(
        queryClient,
        buildPresentation({
          kind: "failed",
          targetHostId: null,
          originalHostId: "host-a",
        }),
      );

      await waitForSessionReady();

      // THE FINDING: the canvas survived the failure. Asserting only that the
      // failure card is shown (below) is precisely the trap this arm exists
      // to avoid - that assertion alone passes on the unfixed tree, which
      // rendered `EpicRepointFailure` INSTEAD OF the session body and
      // unmounted `TileCanvas` (and every tile with it) in the process.
      const canvasSurvivedTheFailure = screen.queryByTestId("tile-canvas-stub");
      expect(canvasSurvivedTheFailure).not.toBeNull();

      expect(screen.queryByTestId("epic-repoint-failure")).not.toBeNull();

      const canvasWrapper = screen
        .getByTestId("tile-canvas-stub")
        .closest("[data-epic-repoint-read-only]");
      expect(canvasWrapper?.getAttribute("data-epic-repoint-read-only")).toBe(
        "true",
      );

      queryClient.clear();
    });

    it("the establishing-deadline failure trigger (a named, merely-slow target) also keeps the canvas mounted, read-only", async () => {
      installControlledFactory();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 60_000,
          },
        },
      });

      renderShellWithPresentation(
        queryClient,
        buildPresentation({
          kind: "failed",
          targetHostId: "host-b",
          originalHostId: "host-a",
        }),
      );

      await waitForSessionReady();

      // THE FINDING, same as the ∅-host arm above: the canvas survived the
      // failure even though this trigger names a target host (a re-point that
      // was merely slow - nothing is necessarily wrong with the session).
      const canvasSurvivedTheFailure = screen.queryByTestId("tile-canvas-stub");
      expect(canvasSurvivedTheFailure).not.toBeNull();

      expect(screen.queryByTestId("epic-repoint-failure")).not.toBeNull();

      const canvasWrapper = screen
        .getByTestId("tile-canvas-stub")
        .closest("[data-epic-repoint-read-only]");
      expect(canvasWrapper?.getAttribute("data-epic-repoint-read-only")).toBe(
        "true",
      );

      queryClient.clear();
    });
  });

  describe("a task refused on its first open", () => {
    function renderUnserved(presentation: EpicSessionPresentation): void {
      renderShellWithPresentation(new QueryClient(), presentation);
    }

    it("says there is no access and offers the task list", () => {
      renderUnserved({
        ...buildPresentation({
          kind: "failed",
          targetHostId: null,
          originalHostId: null,
        }),
        kind: "failed",
        unserved: "no-access",
      });

      expect(screen.getByRole("status").textContent).toBe(
        "You do not have access to this task.",
      );
      fireEvent.click(screen.getByRole("button", { name: "See your tasks" }));
      expect(taskList).toHaveBeenCalledOnce();
    });

    it("names the computers it may be on and retries", () => {
      const presentation = buildPresentation({
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
      });
      renderUnserved({
        ...presentation,
        kind: "failed",
        unserved: "not-found",
        unservedComputers: ["Laptop", "Desk"],
      });

      expect(screen.getByRole("status").textContent).toBe(
        "Could not find this task.",
      );
      expect(
        screen.getByText(/computer that is off: Laptop, Desk\./),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(presentation.retry).toHaveBeenCalledOnce();
    });
  });

  describe("a restored chat before and after its session handle", () => {
    const RESTORED = {
      tile: {
        epicId: EPIC_ID,
        chatId: "restored-chat",
        viewTabId: TAB_ID,
        tileInstanceId: "restored-tile",
      },
      hostId: "host-test",
      canRetain: () => true,
      mayConfirm: () => true,
      mayEdit: () => true,
    };
    const NODE = {
      id: RESTORED.tile.chatId,
      instanceId: RESTORED.tile.tileInstanceId,
      type: "chat" as const,
      name: "Restored chat",
      hostId: RESTORED.hostId,
    };

    beforeEach(() => {
      desktopOwnership.claims = true;
      installControlledFactory();
      useEpicCanvasStore.setState({
        tabsById: {
          [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Restored" },
        },
        canvasByTabId: {
          [TAB_ID]: {
            root: pane("restored-pane", [NODE.instanceId]),
            activePaneId: "restored-pane",
            tilesByInstanceId: { [NODE.instanceId]: NODE },
            sizesByGroupId: {},
          },
        },
        openTabOrder: [TAB_ID],
        activeTabId: TAB_ID,
      });
      const ref = { kind: "epic" as const, id: TAB_ID };
      useTabsStore.getState().ensurePresent(ref);
      useTabsStore.getState().focusRef(ref);
      // The geometry-only slot and the live slot are the only usable boxes;
      // a record mounts its body on the first usable rect.
      vi.spyOn(
        HTMLElement.prototype,
        "getBoundingClientRect",
      ).mockImplementation(function (this: HTMLElement) {
        const width = this.dataset.testid === "tile-surface-slot" ? 400 : 0;
        return new DOMRect(0, 0, width, width === 0 ? 0 : 300);
      });
    });

    afterEach(() => {
      desktopOwnership.claims = false;
      vi.restoreAllMocks();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      resetTileSurfaceMembershipForTesting();
      resetTileSurfaceEnvironmentRegistryForTesting();
      resetTileSurfaceGeometryCoordinatorForTesting();
    });

    function renderRestored(
      presentation: EpicSessionPresentation,
      queryClient: QueryClient,
      withSession: boolean,
    ) {
      const shell = (
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>
      );
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <EpicSessionPresentationContext.Provider
              value={{ ...presentation, desktopOwnershipClaimed: true }}
            >
              <StableTileSurfaceHost
                renderRecordBody={() => <div data-testid="live-body" />}
              />
              {withSession ? (
                <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
                  {shell}
                </TestEpicSessionTab>
              ) : (
                shell
              )}
            </EpicSessionPresentationContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    it.each(["silence", "new failure"] as const)(
      "restores Retry without a session after a move (%s)",
      (outcome) => {
        const previous = useAuthStore.getState().contextMetadata;
        useAuthStore.setState({
          contextMetadata: { userId: "owner-1", username: "Owner" },
        });
        const client = new QueryClient();
        const failed = () =>
          buildPresentation({
            kind: "failed",
            targetHostId: "host-b",
            originalHostId: null,
          });
        const initial = failed();
        vi.useFakeTimers();
        try {
          const view = render(renderRestored(initial, client, false));
          expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
          const finish = moveComputer("host-b", "owner-1", "personal");
          finish();
          act(() => {
            vi.advanceTimersByTime(59_999);
          });
          expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
          const current = outcome === "silence" ? initial : failed();
          if (outcome === "silence") {
            act(() => {
              vi.advanceTimersByTime(1);
            });
          } else {
            view.rerender(renderRestored(current, client, false));
          }
          fireEvent.click(screen.getByRole("button", { name: "Retry" }));
          expect(current.retry).toHaveBeenCalledOnce();
          expect(screen.queryByTestId("live-body")).toBeNull();
        } finally {
          cleanup();
          vi.useRealTimers();
          useAuthStore.setState({ contextMetadata: previous });
          client.clear();
        }
      },
    );

    it.each([
      { kind: "establishing" as const, targetHostId: null, card: false },
      { kind: "failed" as const, targetHostId: null, card: true },
      { kind: "failed" as const, targetHostId: "host-b", card: true },
    ])(
      "waits for the session before placing the restored chat ($kind, target $targetHostId)",
      async ({ kind, targetHostId, card }) => {
        const queryClient = new QueryClient();
        const presentation = buildPresentation({
          kind,
          targetHostId,
          originalHostId: null,
        });
        const view = render(renderRestored(presentation, queryClient, false));

        expect(screen.queryByLabelText("Restored draft")).toBeNull();
        expect(screen.queryByText("Loading task…")).toBeNull();
        if (kind === "establishing") {
          expect(screen.getByText("Loading conversation…")).toBeTruthy();
          expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        }
        expect(screen.queryByTestId("live-body")).toBeNull();
        expect(screen.queryByTestId("epic-repoint-failure") !== null).toBe(
          card,
        );

        view.rerender(renderRestored(presentation, queryClient, true));

        expect(await screen.findByTestId("live-body")).toBeTruthy();

        queryClient.clear();
      },
    );
  });

  describe("the canvas frame's border (flush surface)", () => {
    it("draws a 1px canvas-border frame around the canvas, on every side while the tabs run across the top", () => {
      placeArrangement({ tabStripPlacement: "top", sidebarSide: "right" });
      render(
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>,
      );

      const frame = canvasFrame();
      expect(frame.className).toContain("border");
      expect(frame.className).toContain("border-canvas-border/70");
      expect(frame.className).toContain("max-md:border-0");
      expect(frame.className).not.toContain("md:border-s-0");
      expect(frame.className).not.toContain("md:border-e-0");
    });

    it("suppresses its bottom border while the app status bar is shown below it, so the two never double up", () => {
      render(
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>,
      );

      // DEFAULT_ARRANGEMENT hosts both readings on the status bar, so it is
      // shown by default - the canvas frame's own border-b would otherwise
      // stack directly on the status bar's border-t.
      expect(canvasFrame().className).toContain("md:border-b-0");
    });

    it("draws its own bottom border once the status bar has nothing hosted there to show", () => {
      useLayoutStore.setState({
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          usageHost: "header",
          resourceHost: "header",
        },
      });
      render(
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>,
      );

      expect(canvasFrame().className).not.toContain("md:border-b-0");
    });

    it("keeps its own bottom border when both readings name the status bar but both are hidden, since no strip is mounted to draw one", () => {
      // Placement says the footer hosts them; the shell mounts nothing for two
      // hidden readings (U1), so the frame is the only bottom edge.
      useLayoutStore.getState().setRegionValues("usageLimits", {
        shown: "hidden",
      });
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        shown: "hidden",
      });
      render(
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>,
      );

      expect(canvasFrame().className).not.toContain("md:border-b-0");
    });

    // `seam = stripEdge === sidebarSide ? null : stripEdge`: only a side strip
    // on the side AWAY from the sidebar meets the canvas, and only that edge
    // drops its border. `suppressed: null` rows keep the full frame.
    it.each([
      {
        tabStripPlacement: "left",
        sidebarSide: "right",
        suppressed: "md:border-s-0",
      },
      {
        tabStripPlacement: "right",
        sidebarSide: "left",
        suppressed: "md:border-e-0",
      },
      { tabStripPlacement: "top", sidebarSide: "left", suppressed: null },
      { tabStripPlacement: "top", sidebarSide: "right", suppressed: null },
      { tabStripPlacement: "left", sidebarSide: "left", suppressed: null },
      { tabStripPlacement: "right", sidebarSide: "right", suppressed: null },
    ] as const)(
      "suppresses only the seam-side border where the canvas meets the side strip: strip=$tabStripPlacement, sidebar=$sidebarSide",
      ({ tabStripPlacement, sidebarSide, suppressed }) => {
        placeArrangement({ tabStripPlacement, sidebarSide });
        render(
          <EpicSurfaceActiveContext value>
            <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
          </EpicSurfaceActiveContext>,
        );

        const frame = canvasFrame();
        for (const seamClass of ["md:border-s-0", "md:border-e-0"]) {
          if (seamClass === suppressed) {
            expect(frame.className).toContain(seamClass);
          } else {
            expect(frame.className).not.toContain(seamClass);
          }
        }
      },
    );
  });

  it("closes only this task's real tabs in this window when EpicShell's task stops being editable", async () => {
    const controlled = installControlledFactory();
    const browserView = new FakeBrowserViewBridge({});
    const closeSpy = vi.spyOn(browserView, "closeRealTabsOfTask");
    const runnerHost = createFakeRunnerHost({ browserView });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext value={runnerHost}>
          <TooltipProvider>
            <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
              <EpicSurfaceActiveContext value>
                <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
              </EpicSurfaceActiveContext>
            </TestEpicSessionTab>
          </TooltipProvider>
        </RunnerHostContext>
      </QueryClientProvider>,
    );

    await serveEpic(controlled, "Live Epic");
    await waitForSessionReady();
    expect(closeSpy).not.toHaveBeenCalled();

    revokeAccess(controlled);
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(closeSpy).toHaveBeenCalledWith(EPIC_ID);

    queryClient.clear();
  });
});
