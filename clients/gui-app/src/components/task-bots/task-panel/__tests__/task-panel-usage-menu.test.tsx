import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { TaskPanel, TaskPanelMoreMenu } from "../task-panel";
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
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  clearSandboxUsage,
  openSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

/**
 * The task panel's More menu opens the task's Usage dialog on its overview; a
 * sandbox picked in that dialog is a request the shell's one request dialog
 * answers, so the menu's dialog gives way to it rather than stack under it.
 * The real task panel and the real shell over one real session; only the
 * canvas under the shell is a stub.
 */

// Whether the open task offers "Make this task a factory": its listing and its
// computer's support are what the real offer reads; the menu only asks.
const factory = vi.hoisted(() => ({ offered: false }));

vi.mock("@/components/task-bots/factory-offer-dialog", async () => {
  const { DropdownMenuItem } = await import("@/components/ui/dropdown-menu");
  return {
    useFactoryOfferShown: () => factory.offered,
    FactoryMenuItem: () =>
      factory.offered ? (
        <DropdownMenuItem>Make this task a factory</DropdownMenuItem>
      ) : null,
  };
});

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

/** What the epic shell around the panel provides, which the Agents and Artifacts trees read. */
const SNAPSHOT_LOADED = { snapshotLoaded: true, snapshotFetchError: null };

beforeEach(() => {
  chatTreeLayout.reset();
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  clearSandboxUsage();
  factory.offered = false;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    chatArchiveVisibilityByEpicId: {},
  });
  signIn(VIEWER);
});

afterEach(() => {
  cleanup();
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

  it("opens the task's Usage overview", async () => {
    await openUsageFromMenu();

    // The overview the menu opens has no way back to itself to offer.
    expect(screen.queryByRole("button", { name: /^Overview$/ })).toBeNull();
    expect(usageDialogs()).toHaveLength(1);
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("gives way to the request dialog when a sandbox is picked in it: that sandbox shown, one dialog, and Overview returns to the overview", async () => {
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
      .click(screen.getByRole("button", { name: /^Overview$/ }));
    await waitFor(() => {
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    });
    expect(usageDialogs()).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Second box" })).toBeNull();
  });
});

describe("the task panel's More menu, Show archived bots on the desktop", () => {
  /** A live task holding one archived bot, with its ⋯ menu open. */
  async function openMenuWithAnArchivedBot(): Promise<void> {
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
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task has no session");
    const archivedBot = chatProjection("bot-archived", {
      chatKind: "bot",
      archivedAt: 9,
    });
    act(() => {
      handle.store.setState({
        chats: {
          allIds: [archivedBot.id],
          byId: { [archivedBot.id]: archivedBot },
        },
      });
    });
    await userEvent.setup().click(await screen.findByTestId("task-panel-more"));
  }

  function switchOff(...regions: ReadonlyArray<"railBots" | "railAgents">) {
    for (const region of regions) {
      useLayoutStore.getState().setRegionValues(region, { shown: "hidden" });
    }
  }

  it("opens the Bots panel", async () => {
    useLeftPanelStore.getState().setActivePanelIdAndExpand(TAB_ID, "artifacts");
    await openMenuWithAnArchivedBot();

    await userEvent
      .setup()
      .click(await screen.findByText("Show archived bots"));

    expect(useLeftPanelStore.getState().activePanelIdByTabId[TAB_ID]).toBe(
      "bots",
    );
  });

  it("opens Agents' tree while Bots is switched off", async () => {
    switchOff("railBots");
    useLeftPanelStore.getState().setActivePanelIdAndExpand(TAB_ID, "artifacts");
    await openMenuWithAnArchivedBot();

    await userEvent
      .setup()
      .click(await screen.findByText("Show archived bots"));

    expect(useLeftPanelStore.getState().activePanelIdByTabId[TAB_ID]).toBe(
      "chats",
    );
  });

  it("is left out while Bots and Agents are both switched off", async () => {
    switchOff("railBots", "railAgents");
    await openMenuWithAnArchivedBot();
    await screen.findByTestId("epic-usage-menu-item");

    expect(screen.queryByText("Show archived bots")).toBeNull();
  });
});

describe("the column's task menu, its separators", () => {
  async function openColumnMenu(): Promise<HTMLElement> {
    const controlled = installControlledFactory();
    renderTask(
      <>
        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
        <EpicSessionGate fallback={null}>
          <EpicViewTabContext.Provider value={TAB_ID}>
            <TaskPanelMoreMenu
              epicId={EPIC_ID}
              tabId={TAB_ID}
              moreRegion={null}
            />
          </EpicViewTabContext.Provider>
        </EpicSessionGate>
      </>,
    );
    await liveSession(controlled);
    await userEvent.setup().click(await screen.findByTestId("task-panel-more"));
    return screen.findByRole("menu");
  }

  function separatorsInARow(menu: HTMLElement): number {
    const items = Array.from(menu.children);
    return items.filter(
      (item, index) =>
        item.getAttribute("role") === "separator" &&
        items[index - 1]?.getAttribute("role") === "separator",
    ).length;
  }

  it("draws no two separators in a row where the desktop offers no views and no factory", async () => {
    const menu = await openColumnMenu();

    expect(menu.querySelectorAll('[role="separator"]').length).toBeGreaterThan(
      0,
    );
    expect(separatorsInARow(menu)).toBe(0);
    expect(screen.queryByText("Make this task a factory")).toBeNull();
  });

  it("draws a separator before the factory item when the task offers one", async () => {
    factory.offered = true;
    const menu = await openColumnMenu();

    const item = await screen.findByText("Make this task a factory");
    const row = item.closest('[role="menuitem"]');
    expect(row?.previousElementSibling?.getAttribute("role")).toBe("separator");
    expect(separatorsInARow(menu)).toBe(0);
  });
});
