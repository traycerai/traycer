import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TaskDashboardTile } from "@/components/factory-dashboard/task-dashboard-dialog";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { TaskPanel } from "../task-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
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
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useTaskUsageNavigation } from "@/hooks/usage-analytics/use-task-usage-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  clearSandboxUsage,
  openSandboxUsage,
  openSandboxUsageFromCard,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

/**
 * The task panel's More menu opens the task's Usage dialog on its overview; a
 * sandbox picked in that dialog is a request the shell's one request dialog
 * answers, so the menu's dialog gives way to it rather than stack under it.
 * The real task panel and the real shell over one real session; only the canvas
 * under the shell is a stub.
 */

vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
}));

const taskSandboxFixture: {
  hosts: Array<{
    readonly hostId: string;
    readonly label: string;
    readonly principal: { readonly kind: "user"; readonly id: string };
    readonly reach: "same_principal";
    readonly sandboxEnd: null;
  }>;
  sandboxes: SandboxSummary[];
} = {
  hosts: [],
  sandboxes: [],
};

const hostClient = {
  createRequesterForHostId: (hostId: string) => ({
    ...hostClient,
    getActiveHostId: () => hostId,
  }),
  getActiveHostId: () => "host-test",
  getActiveHost: () =>
    taskSandboxFixture.hosts.length > 0
      ? { hostId: "host-test", websocketUrl: "ws://localhost:0" }
      : null,
  getRequestContextUserId: () =>
    taskSandboxFixture.hosts.length > 0 ? VIEWER : null,
  onChange: () => () => undefined,
  request: vi.fn((method: string) => {
    if (method === "epic.listTaskHosts")
      return Promise.resolve({ hosts: taskSandboxFixture.hosts });
    // Every listed sandbox was charged in the period.
    if (
      method === "host.usage.sandboxSummary" &&
      taskSandboxFixture.sandboxes.length > 0
    )
      return Promise.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: taskSandboxFixture.sandboxes.map((sandbox) => ({
          sandboxId: sandbox.id,
          settledAmountMc: 1250,
          awakeMinutes: 1,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 1,
          days: [],
        })),
      });
    if (method === "epic.listTasks")
      return Promise.resolve({ tasks: [], hasMore: false });
    return Promise.reject(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "Unmocked test method",
        requestId: "test-req",
        method,
        fatalDetails: null,
      }),
    );
  }),
  requestWithSignal: (method: string) => hostClient.request(method),
  requestWithOptions: (method: string) => hostClient.request(method),
};

const hostBinding = {
  hostClient,
  directory: null,
  auth: {
    listSandboxes: () =>
      Promise.resolve({
        kind: "ok" as const,
        response: { sandboxes: taskSandboxFixture.sandboxes },
      }),
    getSandbox: (id: string) => {
      const found = taskSandboxFixture.sandboxes.find((row) => row.id === id);
      return Promise.resolve(
        found === undefined
          ? { kind: "not-found" as const }
          : { kind: "ok" as const, sandbox: found },
      );
    },
  },
};

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hostClient,
  useHostRuntimeClient: () => hostClient,
  useHostBinding: () => hostBinding,
  useAuthService: () => ({
    revalidateCurrentContext: vi.fn(() => Promise.resolve({ kind: "valid" })),
  }),
}));

// A host answers the dialog only where a case lists sandboxes to report on.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () =>
    taskSandboxFixture.sandboxes.length > 0 ? hostClient : null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
}));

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

vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: () => null,
}));

// One box per pane of the task's canvas.
vi.mock(
  "@/components/epic-canvas/canvas/tile-canvas",
  async (importOriginal) => {
    const { useEpicCanvasStore: store } =
      await import("@/stores/epics/canvas/store");
    const { collectPanes } = await import("@/stores/epics/canvas/tile-tree");
    return {
      ...(await importOriginal<
        typeof import("@/components/epic-canvas/canvas/tile-canvas")
      >()),
      TileCanvas: (props: { readonly tabId: string }) => {
        const canvas = store((state) => state.canvasByTabId[props.tabId]);
        const panes =
          canvas === undefined || canvas.root === null
            ? []
            : collectPanes(canvas.root);
        const dashboard = Object.values(canvas?.tilesByInstanceId ?? {}).find(
          (tile) => tile?.type === "dashboard",
        );
        return (
          <div data-testid="tile-canvas-stub">
            {dashboard?.type === "dashboard" ? (
              <TabHostContext value={dashboard.hostId}>
                <TaskDashboardTile
                  node={dashboard}
                  epicId={dashboard.epicId}
                  viewTabId={props.tabId}
                />
              </TabHostContext>
            ) : null}
            {panes.map((pane) => (
              <div key={pane.id} data-testid="pane-stub" />
            ))}
          </div>
        );
      },
    };
  },
);

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const { useAuthStore: auth } = await import("@/stores/auth/auth-store");
  return {
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >()),
    useSandboxReadsEnabled: () => auth((state) => state.status === "signed-in"),
  };
});

// What the task panel asks the host of its chats' notifications.
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
  }) =>
    input.scopes.map((scope) => ({
      hostId: scope.hostId,
      chatIds: scope.chatIds,
      dead: false,
      reachable: true,
      data: { epics: {}, chats: {}, complete: true },
      hasAnswer: true,
      isPending: false,
      error: null,
    })),
}));
vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: (args: {
      readonly hostId: string | null;
    }) => ({
      data: { epics: {}, chats: {}, complete: true },
      hasAnswer: true,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
      hostId: args.hostId,
    }),
  }),
);
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    // The reading of the connection, calm: the menu is drawn from it.
    EpicConnectionStatusReader: (props: {
      readonly children: (status: {
        readonly text: string;
        readonly sentences: ReadonlyArray<string>;
        readonly severity: "steady";
        readonly announcement: null;
      }) => ReactNode;
    }) =>
      props.children({
        text: "Connected",
        sentences: [],
        severity: "steady",
        announcement: null,
      }),
  }),
);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-usage-request";
const VIEWER = "viewer-1";
const TAB_ID = "tab-usage-request";

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

interface ControlledSession {
  readonly driver: LaneSessionDriver;
  readonly opened: () => number;
}

function installControlledFactory(): ControlledSession {
  let opened = 0;
  const driver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Task",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: () => {
      opened += 1;
    },
  });
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker(driver.factories).createWorker(),
  );
  return { driver, opened: () => opened };
}

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

/** The Usage dialogs drawn, whatever hides one behind another. */
function usageDialogs(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="epic-usage-dialog"]'),
  );
}

function renderTask(children: ReactNode): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          {children}
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** Lets the task's session take its snapshot, so the shell's body is drawn. */
async function liveSession(controlled: ControlledSession): Promise<void> {
  await waitFor(() => {
    expect(controlled.opened()).toBeGreaterThan(0);
  });
  act(() => {
    controlled.driver.serve(laneTask({ title: "Task" }));
  });
  await screen.findAllByTestId("tile-canvas-stub");
}

/** What the epic shell around the panel provides, which the Agents and Artifacts trees read. */
const SNAPSHOT_LOADED = { snapshotLoaded: true, snapshotFetchError: null };

beforeEach(() => {
  taskSandboxFixture.hosts = [];
  taskSandboxFixture.sandboxes = [];
  taskPanelLayout.reset();
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  clearSandboxUsage();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    chatArchiveVisibilityByEpicId: {},
  });
  signIn(VIEWER);
});

afterEach(() => {
  cleanup();
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
  clearSandboxUsage();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  __getOpenEpicRegistryForTests().disposeAll();
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
});

describe("the task panel's More menu, Usage", () => {
  beforeEach(() => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
  });

  async function openUsageFromMenu(): Promise<void> {
    const controlled = installControlledFactory();
    renderTask(
      <>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
        <EpicSessionGate fallback={null}>
          <EpicViewTabContext.Provider value={TAB_ID}>
            <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
              <TaskPanel epicId={EPIC_ID} tabId={TAB_ID} />
            </SnapshotLoadingProvider>
          </EpicViewTabContext.Provider>
        </EpicSessionGate>
      </>,
    );
    await liveSession(controlled);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("task-panel-more"));
    await user.click(await screen.findByTestId("epic-usage-menu-item"));
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(1);
    });
  }

  it("opens the task's Usage overview with task sandbox navigation", async () => {
    taskSandboxFixture.hosts = [
      {
        hostId: "host-sandbox-2",
        label: "Second box",
        principal: { kind: "user", id: VIEWER },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ];
    taskSandboxFixture.sandboxes = [
      sandboxSummaryFixture({
        id: "sandbox-2",
        hostId: "host-sandbox-2",
        displayName: "Second box",
        state: "suspended",
      }),
    ];
    await openUsageFromMenu();

    expect(screen.queryByRole("button", { name: "All usage" })).toBeNull();
    expect(usageDialogs()).toHaveLength(1);
    expect(useSandboxUsageNavigation.getState().request).toBeNull();

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Second box" }));
    expect(
      await screen.findByRole("heading", { name: "Second box" }),
    ).not.toBeNull();
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(1);
    });
  });

  it("keeps a sandbox open until the last Usage surface leaves the task", () => {
    const tile = renderHook(() => useTaskUsageNavigation(EPIC_ID, true));
    act(() => openSandboxUsage(EPIC_ID, "sandbox-2", "Second box"));
    const dialog = renderHook(
      (active: boolean) => useTaskUsageNavigation(EPIC_ID, active),
      { initialProps: true },
    );
    dialog.rerender(false);
    expect(tile.result.current.selectedSandboxId).toBe("sandbox-2");
    tile.unmount();
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("shows a picked sandbox in the menu's Usage dialog: one dialog, and All usage returns to the overview", async () => {
    await openUsageFromMenu();

    act(() => {
      openSandboxUsage(EPIC_ID, "sandbox-2", "Second box");
    });

    expect(
      await screen.findByRole("heading", { name: "Second box" }),
    ).not.toBeNull();
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(1);
    });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "All usage" }));
    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(usageDialogs()).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();
  });
});

describe("the task panel's More menu, its groups", () => {
  beforeEach(() => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
  });

  async function mountPanel(snapshotLoaded: boolean): Promise<void> {
    const controlled = installControlledFactory();
    renderTask(
      <>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
        <EpicSessionGate fallback={null}>
          <EpicViewTabContext.Provider value={TAB_ID}>
            <SnapshotLoadingProvider value={SNAPSHOT_LOADED}>
              <TaskPanel epicId={EPIC_ID} tabId={TAB_ID} />
            </SnapshotLoadingProvider>
          </EpicViewTabContext.Provider>
        </EpicSessionGate>
      </>,
    );
    await liveSession(controlled);
    if (!snapshotLoaded) {
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("the task has no session");
      act(() => {
        handle.store.setState({ snapshotLoaded: false });
      });
    }
  }

  async function openMenu(snapshotLoaded: boolean): Promise<HTMLElement> {
    await mountPanel(snapshotLoaded);
    await userEvent.setup().click(await screen.findByTestId("task-panel-more"));
    return screen.findByRole("menu");
  }

  function separators(menu: HTMLElement): HTMLElement[] {
    return Array.from(menu.querySelectorAll<HTMLElement>('[role="separator"]'));
  }

  it("returns focus to More, pressed without focus, when its menu closes on Escape", async () => {
    await mountPanel(true);
    const filter = await screen.findByTestId("task-panel-bots-filter");
    act(() => filter.focus());
    expect(document.activeElement).toBe(filter);
    const more = screen.getByTestId("task-panel-more");
    fireEvent.pointerDown(more, { button: 0 });
    await screen.findByRole("menu");
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  it("draws one separator, last, before the music while the snapshot is not loaded", async () => {
    const menu = await openMenu(false);

    expect(separators(menu)).toHaveLength(1);
    expect(menu.lastElementChild).toBe(separators(menu)[0]);
    expect(screen.queryByTestId("epic-usage-menu-item")).toBeNull();
  });

  /** Opens the task's dashboard from one of its menu's two entries. */
  async function openDashboard(entry: "Dashboard" | "Usage"): Promise<void> {
    recordNegotiatedHostMethods("host-test", [
      "host.usage.summary",
      "host.factory.metrics",
    ]);
    await openMenu(true);
    await userEvent
      .setup()
      .click(screen.getByRole("menuitem", { name: entry }));
    expect(await screen.findByRole("dialog", { name: "Task" })).toBeDefined();
    expect(usageDialogs()).toHaveLength(0);
  }

  function openTab(scope: HTMLElement): string | null {
    return within(scope).getByRole("tab", { selected: true }).textContent;
  }

  it("keeps one period across the dialog's tabs and the work filter on its own tab", async () => {
    await openDashboard("Dashboard");
    const user = userEvent.setup();
    expect(openTab(document.body)).toContain("Overview");
    await user.click(screen.getByRole("tab", { name: "Work" }));
    await user.click(screen.getByTestId("dashboard-period"));
    await user.click(
      screen.getByRole("menuitemradio", { name: "Last 30 days" }),
    );
    await user.click(screen.getByTestId("dashboard-menu"));
    await user.click(screen.getByRole("menuitem", { name: "Filter by label" }));
    await user.type(
      screen.getByRole("textbox", { name: "Filter work by label" }),
      "area=alerts{Enter}",
    );

    await user.click(screen.getByRole("tab", { name: "Usage" }));

    expect(
      screen.getByRole("button", { name: "Period: Last 30 days" }),
    ).toBeDefined();
    expect(screen.queryByText("area: alerts")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Work" }));
    expect(screen.getByText("area: alerts")).toBeDefined();
  });

  it("opens on Usage each time, wherever the last visit ended", async () => {
    await openDashboard("Usage");
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Work" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByTestId("task-panel-more"));
    await user.click(await screen.findByRole("menuitem", { name: "Usage" }));

    await screen.findByRole("dialog", { name: "Task" });
    expect(openTab(document.body)).toContain("Usage");
  });

  it("shows a card's sandbox over the open tab, until another tab is chosen", async () => {
    await openDashboard("Usage");
    expect(openTab(document.body)).toContain("Usage");
    act(() => openSandboxUsage(EPIC_ID, "sandbox-2", "Second box"));
    await screen.findByRole("heading", { name: "Second box" });
    await userEvent.setup().click(screen.getByRole("tab", { name: "Work" }));
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();

    act(() => openSandboxUsageFromCard(EPIC_ID, "sandbox-3", "Third box"));

    expect(
      await screen.findByRole("heading", { name: "Third box" }),
    ).toBeDefined();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("places the dashboard in the current task tab, on the tab being read", async () => {
    await openDashboard("Dashboard");
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Work" }));
    await user.click(screen.getByTestId("dashboard-menu"));
    await user.click(screen.getByRole("menuitem", { name: "Open as tile" }));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (!canvas) throw new Error("Missing canvas");
    const dashboard = Object.values(canvas.tilesByInstanceId).find(
      (tile) => tile?.type === "dashboard",
    );
    if (!dashboard) throw new Error("Missing dashboard tile");
    expect(parseTileRef(serializeTileRef(dashboard))).toEqual(dashboard);
    const tile = await screen.findByTestId("task-dashboard-tile");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(openTab(tile)).toContain("Work");

    // Escape ends a selection from anywhere in the tile.
    const tool = within(tile).getByRole("button", { name: "Change dashboard" });
    await user.click(tool);
    await user.click(
      within(tile).getByRole("tablist", { name: "Dashboard tabs" }),
    );
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(tool);
    expect(tool.getAttribute("aria-pressed")).toBe("false");

    // The tool ends a selection whose request is already open.
    await user.click(tool);
    await user.click(
      within(tile).getByRole("button", { name: "Whole dashboard" }),
    );
    await screen.findByRole("textbox", { name: "Requested changes" });
    await user.click(tool);
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.queryByRole("textbox", { name: "Requested changes" }),
    ).toBeNull();

    await user.click(tool);
    await user.click(
      within(tile).getByRole("button", { name: "Whole dashboard" }),
    );
    await user.type(
      await screen.findByRole("textbox", { name: "Requested changes" }),
      "Add a chart",
    );
    await user.click(screen.getByRole("button", { name: "New bot" }));
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content?.content,
    ).toMatchObject([
      {
        type: "blockquote",
        content: [{ content: [{ text: "Task dashboard · 7 days" }] }],
      },
      { type: "paragraph", content: [{ text: "Add a chart" }] },
    ]);
    await user.click(within(tile).getByTestId("dashboard-menu"));
    expect(screen.queryByRole("menuitem", { name: "Open as tile" })).toBeNull();
  });

  it("quotes the picked chart and the request into the new bot draft", async () => {
    await openDashboard("Dashboard");
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Work" }));
    const tool = screen.getByRole("button", { name: "Change dashboard" });
    const pick = { name: "Comment on Deliveries per day by kind" };
    expect(screen.queryByRole("button", pick)).toBeNull();
    await user.click(tool);
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("button", { name: "Whole dashboard" }),
    ).toBeNull();
    await user.click(tool);
    await user.click(screen.getByRole("button", pick));
    await user.type(
      await screen.findByRole("textbox", { name: "Requested changes" }),
      "Only show reviews",
    );
    await user.click(screen.getByRole("button", { name: "New bot" }));
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: EPIC_ID,
      tabId: TAB_ID,
    });
    const content =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content;
    expect(content?.content).toMatchObject([
      {
        type: "blockquote",
        content: [
          {
            content: [
              {
                text: "Task dashboard · Deliveries per day by kind (widget ID: firstDeliveries) · 7 days",
              },
            ],
          },
        ],
      },
      { type: "paragraph", content: [{ text: "Only show reviews" }] },
    ]);
  });

  it("draws the Usage group's separator, once, before Usage when the snapshot is loaded", async () => {
    const menu = await openMenu(true);
    expect(screen.queryByTestId("task-dashboard-menu-item")).toBeNull();

    expect(separators(menu)).toHaveLength(1);
    expect(separators(menu)[0].nextElementSibling).toBe(
      screen.getByTestId("epic-usage-menu-item"),
    );
  });
});
