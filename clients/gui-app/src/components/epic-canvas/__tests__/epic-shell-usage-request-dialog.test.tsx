import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicUsageMenuDialog } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  HostSandboxUsageSummaryRequest,
  HostSandboxUsageSummaryResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TEST_HOST_ID } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import {
  clearSandboxUsage,
  openSandboxUsage,
  openSandboxUsageFromCard,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";

/**
 * A sandbox's Usage request opens the Usage dialog on that sandbox, from the
 * task's one request dialog that the shell mounts for the active task: the
 * "sandbox created" card and the live sandbox status row both set the request,
 * and no status row holds a Usage button any more. The real shell over a real
 * session; only the canvas under it is a stub that draws one box per pane, so
 * a canvas of several panes can be seen to draw one dialog.
 */

vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
}));

/** Every sandbox the task was charged for; each read is answered from it. */
type TaskSandboxUsage = Pick<
  HostSandboxUsageSummaryResponse,
  "window" | "coverage" | "sandboxes"
>;

type SandboxUsageRead = Pick<
  HostSandboxUsageSummaryRequest,
  "page" | "sandboxId"
>;

const taskSandboxFixture: {
  hosts: Array<{
    readonly hostId: string;
    readonly label: string;
    readonly principal: { readonly kind: "user"; readonly id: string };
    readonly reach: "same_principal";
    readonly sandboxEnd: null;
  }>;
  sandboxes: SandboxSummary[];
  usageReport: TaskSandboxUsage | null;
} = {
  hosts: [],
  sandboxes: [],
  usageReport: null,
};

const CHARGED_SECOND_BOX_REPORT: TaskSandboxUsage = {
  window: { fromAtMs: 0, toAtMs: 1 },
  coverage: "complete",
  sandboxes: [
    {
      sandboxId: "sandbox-2",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      label: null,
      lifetimeAwakeMinutes: 900,
      days: [],
    },
  ],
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
  request: vi.fn((method: string, params: SandboxUsageRead) => {
    if (method === "epic.listTaskHosts")
      return Promise.resolve({ hosts: taskSandboxFixture.hosts });
    if (method === "epic.listTasks")
      return Promise.resolve({ tasks: [], hasMore: false });
    if (
      method === "host.usage.sandboxSummary" &&
      taskSandboxFixture.usageReport !== null
    )
      return Promise.resolve(
        sandboxUsageAnswer(params, taskSandboxFixture.usageReport),
      );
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
  requestWithSignal: (method: string, params: SandboxUsageRead) =>
    hostClient.request(method, params),
  requestWithOptions: (method: string, params: SandboxUsageRead) =>
    hostClient.request(method, params),
};

const hostBinding = {
  hostClient,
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

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  // A case with a usage report needs a client to read it through.
  useHostClientForHostId: () =>
    taskSandboxFixture.usageReport === null ? null : hostClient,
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
        return (
          <div data-testid="tile-canvas-stub">
            {panes.map((pane) => (
              <div key={pane.id} data-testid="pane-stub" />
            ))}
          </div>
        );
      },
    };
  },
);

// What the live sandbox status row reads besides the open task.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-card-costs", () => ({
  useSandboxCardCosts: () => ({ isError: false, data: undefined }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-guest-reading", () => ({
  useSandboxGuestReading: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const { useAuthStore: auth } = await import("@/stores/auth/auth-store");
  return {
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >()),
    useSandboxReadsEnabled: () => auth((state) => state.status === "signed-in"),
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-configurations", () => ({
  useSandboxConfigurations: () => null,
  sandboxConfigurationOf: () => null,
}));
vi.mock("@/hooks/sandboxes/use-team-billing-admin", () => ({
  useTeamBillingAdmin: () => false,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-operation", () => ({
  useSandboxOperation: () => null,
  sandboxOperationShown: () => null,
}));

const EPIC_ID = "epic-usage-request";
const OTHER_EPIC_ID = "epic-usage-request-other";
const VIEWER = "viewer-1";
const TAB_ID = "tab-usage-request";
const SECOND_TAB_ID = "tab-usage-request-second";

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function installControlledFactory(): LaneSessionDriver {
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  const driver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Task",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker(driver.factories).createWorker(),
  );
  return driver;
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
async function liveSession(controlled: LaneSessionDriver): Promise<void> {
  await waitFor(() => {
    controlled.statusCallbacks();
    controlled.stateCallbacks();
  });
  act(() => {
    controlled.serve(laneTask({ title: "Task" }));
  });
  await screen.findAllByTestId("tile-canvas-stub");
}

/** A task tab whose canvas holds a bots pane and a threads pane. */
function twoPaneCanvas(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  store.openBotsPaneTileInTab(tabId, {
    id: "bot-1",
    instanceId: "inst-bot-1",
    type: "chat",
    name: "Bot",
    hostId: TEST_HOST_ID,
  });
  store.openSidePaneTileInTab(tabId, {
    id: "thread-1",
    instanceId: "inst-thread-1",
    type: "chat",
    name: "Thread",
    hostId: TEST_HOST_ID,
  });
  return tabId;
}

beforeEach(() => {
  taskSandboxFixture.hosts = [];
  taskSandboxFixture.sandboxes = [];
  taskSandboxFixture.usageReport = null;
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  clearSandboxUsage();
  signIn(VIEWER);
});

afterEach(() => {
  cleanup();
  clearSandboxUsage();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  __getOpenEpicRegistryForTests().disposeAll();
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
});

describe("the task's Usage dialog for a sandbox's request", () => {
  it("opens on the sandbox a card asks for, in the shell of the active task, with no Usage button beside it", async () => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
    const controlled = installControlledFactory();
    renderTask(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );
    await liveSession(controlled);
    expect(usageDialogs()).toHaveLength(0);

    act(() => {
      openSandboxUsageFromCard(EPIC_ID, "sandbox-1", "Build box");
    });

    expect(await screen.findByRole("dialog")).not.toBeNull();
    expect(
      await screen.findByRole("heading", { name: "Build box" }),
    ).not.toBeNull();
    expect(usageDialogs()).toHaveLength(1);
    // The dialog has no button of its own, where Usage is offered.
    expect(screen.queryByTestId("epic-usage-entry-point")).toBeNull();
  });

  it("opens from a press on the live sandbox status row", async () => {
    const controlled = installControlledFactory();
    const user = userEvent.setup();
    renderTask(
      <>
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>
        <LiveSandboxStatusRow
          summary={sandboxSummaryFixture({
            id: "sandbox-live",
            displayName: "Live box",
            state: "suspended",
          })}
          readOnly
          className={undefined}
          testId={undefined}
        />
      </>,
    );
    await liveSession(controlled);

    await user.click(
      screen.getByRole("button", { name: "View usage for Live box" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Live box" }),
    ).not.toBeNull();
    expect(usageDialogs()).toHaveLength(1);
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      epicId: EPIC_ID,
      sandboxId: "sandbox-live",
      origin: "card",
    });
  });

  it("clears the request when the dialog is closed, and draws nothing after", async () => {
    const controlled = installControlledFactory();
    const user = userEvent.setup();
    renderTask(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );
    await liveSession(controlled);
    act(() => {
      openSandboxUsageFromCard(EPIC_ID, "sandbox-1", "Build box");
    });
    await screen.findByRole("dialog");

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(0);
    });
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("draws one dialog for a canvas of several panes, not one for each", async () => {
    const tabId = twoPaneCanvas();
    const controlled = installControlledFactory();
    renderTask(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={tabId} />
      </EpicSurfaceActiveContext>,
    );
    await liveSession(controlled);
    expect(screen.getAllByTestId("pane-stub")).toHaveLength(2);

    act(() => {
      openSandboxUsageFromCard(EPIC_ID, "sandbox-1", "Build box");
    });

    await screen.findByRole("dialog");
    expect(usageDialogs()).toHaveLength(1);
  });

  it("draws none from a shell that is not the active one, and one from the active shell of a task shown twice", async () => {
    const controlled = installControlledFactory();
    renderTask(
      <>
        <EpicSurfaceActiveContext value={false}>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={SECOND_TAB_ID} />
        </EpicSurfaceActiveContext>
      </>,
    );
    await liveSession(controlled);

    act(() => {
      openSandboxUsageFromCard(EPIC_ID, "sandbox-1", "Build box");
    });

    await screen.findByRole("dialog");
    expect(usageDialogs()).toHaveLength(1);
  });

  it("draws none from a shell that is not active", async () => {
    const controlled = installControlledFactory();
    renderTask(
      <EpicSurfaceActiveContext value={false}>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );
    await liveSession(controlled);

    act(() => {
      openSandboxUsageFromCard(EPIC_ID, "sandbox-1", "Build box");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(usageDialogs()).toHaveLength(0);
    expect(useSandboxUsageNavigation.getState().request).not.toBeNull();
  });

  it("draws none for another task's request, and keeps it for that task", async () => {
    const controlled = installControlledFactory();
    renderTask(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );
    await liveSession(controlled);

    act(() => {
      openSandboxUsageFromCard(OTHER_EPIC_ID, "sandbox-1", "Build box");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(usageDialogs()).toHaveLength(0);
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      epicId: OTHER_EPIC_ID,
    });
  });

  it("draws none for another viewer's request, and clears it", async () => {
    const controlled = installControlledFactory();
    renderTask(
      <EpicSurfaceActiveContext value>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>,
    );
    await liveSession(controlled);

    act(() => {
      useSandboxUsageNavigation.setState({
        request: {
          epicId: EPIC_ID,
          sandboxId: "sandbox-1",
          name: "Build box",
          origin: "card",
          viewerId: "someone-else",
        },
      });
    });

    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(usageDialogs()).toHaveLength(0);
  });
});

/** The task's menu dialog for Usage, opened as the task panel's More menu opens it. */
function MenuDialogHarness(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open the menu's Usage
      </button>
      <span data-testid="menu-dialog-open" data-open={String(open)} />
      <EpicUsageMenuDialog
        viewTabId="view-tab"
        epicId={EPIC_ID}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

describe("a sandbox picked in the menu's Usage dialog", () => {
  beforeEach(() => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
  });

  async function openMenuDialog(): Promise<void> {
    const controlled = installControlledFactory();
    renderTask(
      <>
        <EpicSurfaceActiveContext value>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>
        <MenuDialogHarness />
      </>,
    );
    await liveSession(controlled);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Open the menu's Usage" }));
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(1);
    });
  }

  it("opens on the task's usage report", async () => {
    await openMenuDialog();

    expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("true");
    expect(
      screen.getByTestId("usage-window-7").getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByTestId("epic-usage-all-usage")).toBeNull();
  });

  it("opens a sandbox's detail in the same menu dialog and preserves the picked window back to the report", async () => {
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
    taskSandboxFixture.usageReport = CHARGED_SECOND_BOX_REPORT;
    await openMenuDialog();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("usage-window-30"));
    expect(
      screen.getByTestId("usage-window-30").getAttribute("aria-selected"),
    ).toBe("true");

    await user.click(await screen.findByRole("button", { name: "Second box" }));

    expect(
      await screen.findByRole("heading", { name: "Second box" }),
    ).not.toBeNull();
    expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("true");
    expect(usageDialogs()).toHaveLength(1);
    expect(
      screen.getByTestId("usage-window-30").getAttribute("aria-selected"),
    ).toBe("true");
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      epicId: EPIC_ID,
      sandboxId: "sandbox-2",
      name: "Second box",
    });

    await user.click(screen.getByRole("button", { name: "All usage" }));
    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();
    expect(usageDialogs()).toHaveLength(1);
    expect(
      screen.getByTestId("usage-window-30").getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("shows a clicked sandbox inside the menu dialog itself when no active request dialog is mounted", async () => {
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
    taskSandboxFixture.usageReport = CHARGED_SECOND_BOX_REPORT;
    const controlled = installControlledFactory();
    renderTask(
      <>
        <EpicSurfaceActiveContext value={false}>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>
        <MenuDialogHarness />
      </>,
    );
    await liveSession(controlled);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Open the menu's Usage" }),
    );
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(1);
    });

    await user.click(await screen.findByRole("button", { name: "Second box" }));

    expect(
      await screen.findByRole("heading", { name: "Second box" }),
    ).not.toBeNull();
    expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("true");
    expect(usageDialogs()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "All usage" }));
    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Second box" }));
    await screen.findByRole("heading", { name: "Second box" });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(0);
    });
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("keeps the menu's dialog open for the picked sandbox while silencing the task's request dialog, one dialog and not two", async () => {
    await openMenuDialog();

    act(() => {
      openSandboxUsage(EPIC_ID, "sandbox-2", "Second box");
    });

    expect(
      await screen.findByRole("heading", { name: "Second box" }),
    ).not.toBeNull();
    expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("true");
    expect(usageDialogs()).toHaveLength(1);

    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => {
      expect(usageDialogs()).toHaveLength(0);
    });
    expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("false");
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("returns to the report from the sandbox's All usage control, clearing the request", async () => {
    await openMenuDialog();
    act(() => {
      openSandboxUsage(EPIC_ID, "sandbox-2", "Second box");
    });
    await screen.findByRole("heading", { name: "Second box" });

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "All usage" }));

    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(usageDialogs()).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();
    expect(screen.queryByTestId("epic-usage-all-usage")).toBeNull();
  });
});
