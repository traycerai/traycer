import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicUsageMenuDialog } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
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
 * Usage entry in the status row of the task's active shell: the "sandbox
 * created" card and the live sandbox status row both set the request, and a
 * shell that is not active draws no entry, so a task shown twice opens one
 * dialog. The real shell over a real session; only the canvas under it is a
 * stub that draws one box per pane, so a canvas of several panes can be seen
 * to draw one dialog.
 */

vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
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

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hostClient,
  useHostRuntimeClient: () => hostClient,
  useHostBinding: () => ({ hostClient }),
  useAuthService: () => ({
    revalidateCurrentContext: vi.fn(() => Promise.resolve({ kind: "valid" })),
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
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

// The pill reads the host runtime and the router, which this suite does not
// provide; the status row's Usage entry is what these cases are about.
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    EpicConnectionPill: () => null,
  }),
);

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

interface ControlledStream {
  readonly callbacks: EpicStreamCallbacks;
}

interface ControlledStreams {
  readonly streams: () => ReadonlyArray<ControlledStream>;
}

function buildMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function buildSnapshot(): Uint8Array {
  const donor = new Y.Doc();
  const epic = donor.getMap("epic");
  epic.set("title", "Task");
  epic.set("artifacts", new Y.Map<unknown>());
  epic.set("chats", new Y.Map<unknown>());
  return Y.encodeStateAsUpdate(donor);
}

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function installControlledFactory(): ControlledStreams {
  const streams: ControlledStream[] = [];
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker({
      streamClientFactory: (_epicId, callbacks) => {
        streams.push({ callbacks });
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
  return { streams: () => streams };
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
async function liveSession(controlled: ControlledStreams): Promise<void> {
  await waitFor(() => {
    expect(controlled.streams().length).toBeGreaterThan(0);
  });
  act(() => {
    controlled
      .streams()[0]
      .callbacks.onConnectionStatus("open", null, true, null);
    controlled.streams()[0].callbacks.onSnapshot(buildMeta(), buildSnapshot());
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
  it("opens on the sandbox a card asks for, in the shell of the active task, from the one dialog the status row's Usage entry owns", async () => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
    const controlled = installControlledFactory();
    renderTask(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);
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
    // The row's Usage button is drawn beside it and opens none of its own.
    expect(screen.getAllByTestId("epic-usage-entry-point")).toHaveLength(1);
  });

  it("opens from a press on the live sandbox status row", async () => {
    const controlled = installControlledFactory();
    const user = userEvent.setup();
    renderTask(
      <>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
        <LiveSandboxStatusRow
          summary={sandboxSummaryFixture({
            id: "sandbox-live",
            displayName: "Live box",
            state: "suspended",
          })}
          density="card"
          creatingSince={null}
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
    renderTask(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);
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
    renderTask(<EpicShell epicId={EPIC_ID} tabId={tabId} active />);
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
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active={false} />
        <EpicShell epicId={EPIC_ID} tabId={SECOND_TAB_ID} active />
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
    renderTask(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active={false} />);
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
    renderTask(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);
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
    renderTask(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);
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
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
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

  it("opens on the task's overview", async () => {
    await openMenuDialog();

    expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("true");
    expect(screen.queryByRole("button", { name: /^Overview$/ })).toBeNull();
  });

  it("closes the menu's dialog and shows that sandbox in the task's request dialog, one dialog and not two", async () => {
    await openMenuDialog();

    act(() => {
      openSandboxUsage(EPIC_ID, "sandbox-2", "Second box");
    });

    expect(
      await screen.findByRole("heading", { name: "Second box" }),
    ).not.toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("menu-dialog-open").dataset.open).toBe("false");
    });
    expect(usageDialogs()).toHaveLength(1);
  });

  it("returns to the overview from the sandbox's Overview control, clearing the request", async () => {
    await openMenuDialog();
    act(() => {
      openSandboxUsage(EPIC_ID, "sandbox-2", "Second box");
    });
    await screen.findByRole("heading", { name: "Second box" });

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /^Overview$/ }));

    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(usageDialogs()).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();
    // The overview is the page the dialog is on now.
    expect(
      screen
        .getByRole("button", { name: /^Overview$/ })
        .getAttribute("aria-current"),
    ).toBe("page");
  });
});
