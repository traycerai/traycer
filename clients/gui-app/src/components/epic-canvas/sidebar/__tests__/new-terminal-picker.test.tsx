import { IDLE_WAKE_GUARD } from "@/hooks/sandboxes/__tests__/sandbox-wake-guard-fixture";
import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  hasActiveTestSelectionAuthority,
  mountTestSelectionAuthority,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { RenderResult } from "@testing-library/react";
import type {
  WorktreeBindingSelectorDisabledReason,
  WorktreeBindingSelectorRowV12,
} from "@traycer/protocol/host";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { NewTerminalPicker } from "../new-terminal-picker";
import {
  TerminalsPanelActions,
  TerminalsPanelBody,
} from "../epic-terminal-sidebar";
import { NewTerminalStagedHandoff } from "../new-terminal-staged-handoff";
import { subscribeStagedTerminalLaunch } from "../new-terminal-staged-launch";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { hasTerminalPendingCreate } from "@/lib/terminals/pending-create-identity";
import { paneTabRefs } from "@/stores/epics/canvas/actions";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isHostEpicTerminalRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { resetEpicTerminalDurableCreatesForTests } from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { modLabel } from "@/lib/keybindings/platform";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readTerminalRequest,
  swapTerminalRequest,
} from "@/lib/sandboxes/pending-stage-storage";

vi.mock("@/components/epic-canvas/snapshots/snapshot-loading-context", () => ({
  SnapshotGate: (props: { readonly children: ReactNode }) => props.children,
}));
vi.mock("../use-epic-terminals-panel", () => ({
  useEpicTerminalsPanel: () => ({
    computerNeeded: false,
    rows: [],
    failedCreates: [],
    isLoading: false,
    isError: false,
    errorMessage: null,
    isRetrying: false,
    retry: vi.fn(),
    hostId: "host-1",
    prepareOpenRow: () => null,
  }),
}));

const sandboxInputs = vi.hoisted(() => ({
  catalogue: null as SandboxCatalogue | null,
}));
const hostOptionsInputs = vi.hoisted(() => ({
  hosts: null as HostScopeOption[] | null,
}));
const stagedSendInput = vi.hoisted(() => ({
  current: null as {
    readonly terminal: {
      readonly open: (
        target: { readonly hostId: string; readonly cwd: string },
        provenance: "user" | "automatic",
      ) => void;
    } | null;
  } | null,
}));
const stagedSend = vi.hoisted(() => ({ real: false }));
// The real staged send reads it for its sandbox verbs.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({}),
  useRunnerHostOrNull: () => null,
}));
const sandboxWake = vi.hoisted(() => ({ pick: vi.fn() }));
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPick: sandboxWake.pick,
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({
      data: sandboxInputs.catalogue,
      isError: false,
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  useSandboxDefaultsLookup: () => () => null,
}));
import { sandboxMutationKeys } from "@/lib/query-keys";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import {
  created,
  harness as stagedSandboxHarness,
  LEGACY_READY_SETTINGS,
  listOf,
  PERSONAL_NEW,
  row,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

const selectById = vi.fn();
const refreshDirectory = vi.fn(() => Promise.resolve([]));
const retryBindings = vi.fn(() => Promise.resolve());

interface BindingsQueryStub {
  readonly data:
    | {
        readonly rows: WorktreeBindingSelectorRowV12[];
        readonly folderlessCwd: string | null;
      }
    | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isFetching?: boolean;
  readonly refetch?: () => Promise<unknown>;
}

const bindingsQuery = vi.hoisted(() => ({
  current: null as BindingsQueryStub | null,
}));

/** The staged sandbox's host: dialable, with its own folderless cwd. */
const SANDBOX_HOST = "host-new";

// The task identity stays inert here; useSandboxStaging and its store are real
// so host choices exercise the terminal's stage-only path.
vi.mock(
  "@/hooks/sandboxes/use-task-sandbox-placement",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-task-sandbox-placement")
    >()),
    useTaskSandboxHost: () => null,
  }),
);

vi.mock(
  "@/components/composer/use-sandbox-staging",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/composer/use-sandbox-staging")
    >()),
    useInTaskSandboxStagingSurface: () => null,
    useSandboxStagingTask: (epicId: string) => ({
      epicId,
      hosts: null,
      groups: [],
      collaborators: null,
    }),
  }),
);
vi.mock(
  "@/components/composer/use-staged-sandbox-send",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/composer/use-staged-sandbox-send")
      >();
    return {
      ...actual,
      useStagedSandboxSend: (
        input: Parameters<typeof actual.useStagedSandboxSend>[0],
      ) => {
        stagedSendInput.current = input;
        const real = actual.useStagedSandboxSend;
        return stagedSend.real
          ? real(input)
          : {
              intercept: () => false,
              admitsStart: () => true,
              startGuard: IDLE_WAKE_GUARD,
              line: null,
            };
      },
    };
  },
);

const SANDBOX_BINDINGS = {
  data: { rows: [], folderlessCwd: "/home/sandbox" },
  isPending: false,
  isError: false,
  isFetching: false,
};
let sandboxDirectoryReady = true;
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpic: () => bindingsQuery.current,
  useWorktreeListBindingsForEpicForClient: () => bindingsQuery.current,
  useTerminalWorkspaceBindings: () => bindingsQuery.current,
  // The sandbox's own client (see `useHostClientForHostId` below) reads its
  // own, empty bindings.
  useTerminalWorkspaceBindingsForClient: (input: {
    readonly client: unknown;
  }) =>
    input.client !== SANDBOX_HOST
      ? bindingsQuery.current
      : {
          ...SANDBOX_BINDINGS,
          data: sandboxDirectoryReady ? SANDBOX_BINDINGS.data : undefined,
        },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  // Only the staged sandbox's host is named here; it stands in for its client.
  useHostClientForHostId: (hostId: string | null) =>
    hostId === SANDBOX_HOST ? SANDBOX_HOST : null,
}));
// The picker reads a directory entry only for the staged sandbox's host.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === SANDBOX_HOST ? { hostId: SANDBOX_HOST } : null,
}));
vi.mock("@/lib/host/transport-key", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/transport-key")>();
  return {
    ...actual,
    dialableHostEndpoint: (
      entry: Parameters<typeof actual.dialableHostEndpoint>[0],
    ) =>
      entry !== null && entry.hostId === SANDBOX_HOST
        ? "sbx-endpoint"
        : actual.dialableHostEndpoint(entry),
  };
});

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({
    status: "reachable",
    hostLabel: "MacBook",
    unavailability: null,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [{ hostId: "host-1" }],
    fetchStatus: "idle",
  }),
}));

function stubLoadedBindings(): void {
  bindingsQuery.current = {
    data: {
      rows: [
        makeRow("host-1", "/work/traycer", "main", null),
        makeRow("host-2", "/work/traycer-wt/feature-x", "feature-x", null),
      ],
      folderlessCwd: "/Users/tgill",
    },
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: retryBindings,
  };
}

// This suite is about the WORKSPACE / terminal-launch list, not the host
// list, so it mocks `useHostOptions` at the boundary (the same pattern panel
// suites use for `useHostScope`) rather than standing up the six hooks it
// composes. The host section itself is now a collapsed `HostSwitcher`
// trigger (one host here, so its nested popover renders no search box, just
// the one option row).
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: offeredHostOptions(),
      readHosts: offeredHostOptions,
    }),
}));

function offeredHostOptions(): readonly HostScopeOption[] {
  return (
    hostOptionsInputs.hosts ?? [
      hostScopeOptionFixture({ hostId: "host-1", name: "MacBook" }),
    ]
  );
}

vi.mock("@/components/composer/new-sandbox-rows", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/composer/new-sandbox-rows")
  >()),
  useSandboxCatalogueReader: () => () => sandboxInputs.catalogue,
}));

// `NewTerminalPickerBody` also reads this directly (the folderless-launch
// target's host id), independent of `useHostOptions`.
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));

// The surface pin (`useSurfaceHostPin` -> `useEffectiveHostId`)
// resolves the picker's own pin row when it has none, so an unmocked
// authority store would read a null effective host here.
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...actual,
    useEffectiveHostId: () => {
      const effectiveHostId = actual.useEffectiveHostId();
      return hasActiveTestSelectionAuthority() ? effectiveHostId : "host-1";
    },
    useDerivedEffectiveHostId: () => {
      const effectiveHostId = actual.useEffectiveHostId();
      return hasActiveTestSelectionAuthority() ? effectiveHostId : "host-1";
    },
  };
});

vi.mock("@/lib/host", async () => ({
  ...(await vi.importActual<typeof import("@/lib/host")>("@/lib/host")),
  useHostBinding: () => ({
    directory: {
      refresh: refreshDirectory,
      selectById,
      findById: () => null,
      onChange: () => ({ dispose() {} }),
      isRefreshing: () => false,
      onRefreshStateChange: () => ({ dispose: () => undefined }),
      getLocalHostId: () => null,
    },
  }),
}));

function makeRow(
  hostId: string,
  runningDir: string,
  branch: string,
  disabledReason: WorktreeBindingSelectorDisabledReason | null,
): WorktreeBindingSelectorRowV12 {
  return {
    hostId,
    runningDir,
    workspacePath: "/work/traycer",
    worktreePath: runningDir,
    mode: "worktree",
    isGitRepo: true,
    repoIdentifier: { owner: "traycer", repo: "traycer" },
    branch,
    isPrimary: runningDir.endsWith("traycer"),
    isImported: false,
    setupState: "not_required",
    disabledReason,
    sources: [],
    isGitResolvePending: false,
  };
}

function teamComputerOption(hostId: string, name: string): HostScopeOption {
  const item: HostListItem = {
    hostId,
    displayName: name,
    platform: "linux",
    kind: "machine",
    publicKey: "pk",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    owner: { kind: "team", id: "team-a", name: "Alpha" },
  };
  return hostScopeOptionFixture({
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: true,
    registered: true,
    kind: "machine",
    item,
    sandbox: null,
  });
}

function stoppedSandboxOption(hostId: string, name: string): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    kind: "sandbox",
    sandbox: {
      state: "stopped",
      registryState: "stopped",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId, state: "stopped" }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
}

function resetCanvas(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
}

// The host section now opts the window into the registry liveness poll, and
// that hook stands on TanStack Query - so these boundary-mocked suites need a
// client even though every query in them is disabled (signed-out auth store).
// ONE client for the wrapper's lifetime: constructing it inside the render
// would hand `rerender` a fresh client while existing observers stay attached
// to the old one.
const testQueryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: 0 } },
});
function TestProviders(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={testQueryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function renderWithClient(ui: ReactElement): RenderResult {
  return render(ui, { wrapper: TestProviders });
}

function openPicker(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
  renderWithClient(
    <TooltipProvider>
      <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
  return tabId;
}

function tabTiles(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return [];
  return collectPanes(canvas.root).flatMap((pane) => paneTabRefs(canvas, pane));
}

function launchedTerminalCwd(tile: EpicCanvasTileRef): string | undefined {
  if (tile.type !== "terminal" || !isHostEpicTerminalRef(tile)) {
    return undefined;
  }
  return tile.legacyFallback.cwd;
}

function launchedCwds(tabId: string): ReadonlyArray<string | undefined> {
  return tabTiles(tabId)
    .filter((tile) => tile.type === "terminal")
    .map(launchedTerminalCwd);
}

function renderPanelActions(): {
  readonly tabId: string;
  readonly redraw: () => void;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
  const tree = () => (
    <TooltipProvider>
      <TerminalsPanelActions epicId="epic-1" tabId={tabId} />
    </TooltipProvider>
  );
  const view = renderWithClient(tree());
  return { tabId, redraw: () => view.rerender(tree()) };
}

describe("<NewTerminalPicker />", () => {
  beforeEach(() => {
    cleanup();
    resetCanvas();
    usePanelHeaderMenuStore.setState({ openBySurfaceKey: {} });
    selectById.mockClear();
    refreshDirectory.mockClear();
    retryBindings.mockClear();
    useSurfaceHostSelectionStore.getState().resetForTests();
    useSelectionAuthorityStore.getState().reset();
    stubLoadedBindings();
    sandboxInputs.catalogue = null;
    hostOptionsInputs.hosts = null;
    stagedSendInput.current = null;
    stagedSend.real = false;
    sandboxWake.pick.mockReset();
    sandboxDirectoryReady = true;
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  afterEach(() => {
    useDesktopDialogStore.setState({
      activeDialog: null,
      reportIssueAvailable: false,
      reportIssueContext: null,
    });
    resetEpicTerminalDurableCreatesForTests();
  });

  it("launches from the empty terminals panel", () => {
    mountTestSelectionAuthority({
      hosts: [
        { hostId: "host-1", kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: ["host-1"],
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    renderWithClient(
      <TooltipProvider>
        <TerminalsPanelBody epicId="epic-1" tabId={tabId} />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("epic-terminal-sidebar-empty")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(launchedCwds(tabId)).toEqual(["/work/traycer"]);
  });

  it("opens a terminal in the task's folder from the plus, with no picker", () => {
    const { tabId } = renderPanelActions();
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));

    expect(launchedCwds(tabId)).toEqual(["/work/traycer"]);
    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
  });

  it("opens the picker from the chevron beside the plus", () => {
    const { tabId } = renderPanelActions();
    fireEvent.click(screen.getByRole("button", { name: "New terminal in…" }));

    expect(screen.getByTestId("new-terminal-picker-popover")).toBeTruthy();
    expect(launchedCwds(tabId)).toEqual([]);
  });

  it("waits for the folders before the plus opens a terminal", () => {
    bindingsQuery.current = {
      data: undefined,
      isPending: true,
      isError: false,
      isFetching: true,
    };
    const { tabId, redraw } = renderPanelActions();
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(screen.getByTestId("new-terminal-launching")).toBeTruthy();
    expect(launchedCwds(tabId)).toEqual([]);

    stubLoadedBindings();
    redraw();
    expect(launchedCwds(tabId)).toEqual(["/work/traycer"]);
    expect(screen.queryByTestId("new-terminal-launching")).toBeNull();
  });

  it("opens the picker from the plus when the folders could not be read", () => {
    bindingsQuery.current = {
      data: undefined,
      isPending: false,
      isError: true,
      isFetching: false,
    };
    const { tabId } = renderPanelActions();
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));

    expect(screen.getByTestId("new-terminal-picker-popover")).toBeTruthy();
    expect(launchedCwds(tabId)).toEqual([]);
  });

  it("opens one terminal for a double click or a held Enter on the plus", () => {
    const { tabId } = renderPanelActions();
    const plus = screen.getByRole("button", { name: "New terminal" });
    fireEvent.click(plus, { detail: 1 });
    fireEvent.click(plus, { detail: 2 });
    expect(launchedCwds(tabId)).toEqual(["/work/traycer"]);
    // A held key's repeats would each press the button.
    expect(fireEvent.keyDown(plus, { key: "Enter", repeat: true })).toBe(false);
  });

  it.each(["epic-terminals-panel-add", "epic-terminals-empty-add"])(
    "hands the focus back to %s when the picker it fell back to closes",
    async (opener) => {
      bindingsQuery.current = {
        data: undefined,
        isPending: false,
        isError: true,
        isFetching: false,
      };
      const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
      renderWithClient(
        <TooltipProvider>
          <TerminalsPanelActions epicId="epic-1" tabId={tabId} />
          <TerminalsPanelBody epicId="epic-1" tabId={tabId} />
        </TooltipProvider>,
      );
      const plus = screen.getByTestId(opener);
      plus.focus();
      fireEvent.click(plus);
      fireEvent.keyDown(screen.getByTestId("new-terminal-picker-popover"), {
        key: "Escape",
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(plus);
      });
      expect(launchedCwds(tabId)).toEqual([]);
    },
  );

  it("opens the picker, not a terminal, when the press's computer is another one by the time the folders are known", () => {
    bindingsQuery.current = {
      data: undefined,
      isPending: true,
      isError: false,
      isFetching: true,
    };
    const { tabId, redraw } = renderPanelActions();
    const plus = screen.getByRole("button", { name: "New terminal" });
    plus.focus();
    fireEvent.click(plus);
    // The wait keeps the keyboard's place.
    expect(document.activeElement).toBe(plus);

    stubLoadedBindings();
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(tabSurfaceKey("new-terminal", tabId), "host-2");
    });
    redraw();
    expect(launchedCwds(tabId)).toEqual([]);
    expect(screen.getByTestId("new-terminal-picker-popover")).toBeTruthy();
  });

  it("opens nothing once the panel is gone, or once the person has left its pane", () => {
    const waiting = () => {
      bindingsQuery.current = {
        data: undefined,
        isPending: true,
        isError: false,
        isFetching: true,
      };
    };
    waiting();
    const { tabId } = renderPanelActions();
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    cleanup();
    stubLoadedBindings();
    expect(launchedCwds(tabId)).toEqual([]);

    waiting();
    const pane = (focused: boolean) => (
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        <TooltipProvider>
          <TerminalsPanelActions epicId="epic-1" tabId={tabId} />
        </TooltipProvider>
      </PaneSurfaceActivityContext.Provider>
    );
    const view = renderWithClient(pane(true));
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    view.rerender(pane(false));
    stubLoadedBindings();
    view.rerender(pane(true));
    expect(launchedCwds(tabId)).toEqual([]);
  });

  it("starts nothing on the first Open terminal where the staged sandbox's price isn't known", () => {
    stagedSend.real = true;
    mountTestSelectionAuthority({ hosts: [] });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    renderWithClient(
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));

    fireEvent.click(screen.getByRole("button", { name: /^Open terminal/ }));

    expect(readStagedSandbox(surfaceKey)).toMatchObject({
      phase: "staged",
      sendTaken: false,
    });
    expect(screen.getByTestId("sandbox-wake-offer").textContent).toContain(
      "Nothing has started. Press again to start it anyway.",
    );
  });

  it("starts no sandbox from the plus: a staged one opens the picker", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    useStagedSandboxStore
      .getState()
      .stage(tabSurfaceKey("new-terminal", tabId), PERSONAL_NEW);
    renderWithClient(
      <TooltipProvider>
        <TerminalsPanelActions epicId="epic-1" tabId={tabId} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));

    expect(screen.getByTestId("new-terminal-picker-popover")).toBeTruthy();
    expect(launchedCwds(tabId)).toEqual([]);
  });

  it("opens the staged sandbox's terminal in its own directory once it is ready, with the picker closed", () => {
    // The task binds workspace rows on host-1 and host-2; the picker that
    // staged the sandbox closed while it booted, and the run handed it off.
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, {
      kind: "existing",
      hostId: SANDBOX_HOST,
      sandboxId: "sbx-1",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    store.report(surfaceKey, {
      phase: "handoff",
      createdHostId: SANDBOX_HOST,
      sendTaken: true,
    });
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(surfaceKey, SANDBOX_HOST);

    renderWithClient(
      <NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />,
    );

    const launched = tabTiles(tabId).filter(
      (tile) => launchedTerminalCwd(tile) !== undefined,
    );
    expect(launched.map(launchedTerminalCwd)).toEqual(["/home/sandbox"]);
    expect(readStagedSandbox(surfaceKey)).toBeNull();
  });

  it("sends the same create key when Open terminal is pressed after a restart, a replay, a Cancel and another restart", async () => {
    const previousAuth = useAuthStore.getState();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "A" },
    });
    onTestFinished(() => {
      useAuthStore.setState({
        status: previousAuth.status,
        profile: previousAuth.profile,
        contextMetadata: previousAuth.contextMetadata,
      });
    });
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      locks.releaseAll();
      locks.restore();
    });
    mountTestSelectionAuthority({ hosts: [] });
    sandboxInputs.catalogue = readinessCatalogue({
      warm: 0,
      coldCreateMeasuredMs: 60_000,
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    const press = async () => {
      const { auth, deps } = stagedSandboxHarness(
        {
          createSandbox: () => ({
            kind: "network-error",
            detail: "reply lost",
          }),
        },
        true,
        Date.now(),
      );
      useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
      await act(async () => {
        await runStagedSandbox(
          surfaceKey,
          false,
          { taskId: "task-1", resume: false },
          { ...deps, userId: "user-a" },
        );
      });
      return auth.requests.map((request) => request.clientRequestId);
    };
    // The app restarts: every stage and open menu goes, the store reloads,
    // and the picker opens.
    const restart = async () => {
      cleanup();
      usePanelHeaderMenuStore.setState({ openBySurfaceKey: {} });
      useStagedSandboxStore.getState().clearAll();
      await useStagedSandboxStore.persist.rehydrate();
      renderWithClient(
        <TooltipProvider>
          <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
        </TooltipProvider>,
      );
      fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
    };

    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const [key] = await press();
    expect(key).toBeTruthy();

    await restart();
    expect(await press()).toEqual([key]);
    useStagedSandboxStore.getState().cancel(surfaceKey);
    await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));

    await restart();
    expect(await press()).toEqual([key]);
  });

  it("retires the saved request when the setup line opens the terminal, so a reopened picker restores nothing", async () => {
    const previousAuth = useAuthStore.getState();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "A" },
    });
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      useAuthStore.setState({
        status: previousAuth.status,
        profile: previousAuth.profile,
        contextMetadata: previousAuth.contextMetadata,
      });
      locks.releaseAll();
      locks.restore();
    });
    mountTestSelectionAuthority({ hosts: [] });
    sandboxInputs.catalogue = readinessCatalogue({
      warm: 0,
      coldCreateMeasuredMs: 60_000,
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    const saved = {
      target: PERSONAL_NEW,
      clientRequestId: "key-booting-terminal",
      userId: "user-a",
    };
    expect(await swapTerminalRequest("user-a", surfaceKey, null, saved)).toBe(
      true,
    );
    renderWithClient(
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
    expect(readStagedSandbox(surfaceKey)?.clientRequestId).toBe(
      saved.clientRequestId,
    );
    // The setup line's Open terminal, as the picker hands it to the line.
    await act(async () => {
      stagedSendInput.current?.terminal?.open(
        { hostId: SANDBOX_HOST, cwd: "/home/sandbox" },
        "user",
      );
      await Promise.resolve();
    });

    expect(
      tabTiles(tabId).filter((tile) => tile.type === "terminal"),
    ).toHaveLength(1);
    await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));
    cleanup();
    usePanelHeaderMenuStore.setState({ openBySurfaceKey: {} });
    useStagedSandboxStore.getState().clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    renderWithClient(
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(readTerminalRequest("user-a", surfaceKey)).toBeNull();
  });

  it("keeps New terminal enabled on the pool when a Personal New sandbox row can be staged", () => {
    mountTestSelectionAuthority({ hosts: [] });
    sandboxInputs.catalogue = readinessCatalogue({
      warm: 0,
      coldCreateMeasuredMs: 60_000,
    });
    openPicker();

    expect(
      screen.getByTestId("epic-terminals-panel-add").hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.getByTestId("new-terminal-picker-popover")).toBeDefined();
  });

  it("keeps New terminal enabled on the pool while a retained stage can take it", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: SANDBOX_HOST,
          kind: "sandbox",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    authority.goCold(SANDBOX_HOST);

    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "existing",
      hostId: SANDBOX_HOST,
      sandboxId: "sbx-1",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    renderWithClient(
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>,
    );

    const button = screen.getByTestId("epic-terminals-panel-add");
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    expect(screen.getByTestId("new-terminal-picker-popover")).toBeDefined();
  });

  it("disables New terminal on the pool with no stage or New rows", () => {
    mountTestSelectionAuthority({ hosts: [] });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    renderWithClient(
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>,
    );

    const button = screen.getByTestId("epic-terminals-panel-add");
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
  });

  it("opens and launches when a computer serves with no New sandbox rows", () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-1"],
    });
    const tabId = openPicker();
    expect(
      screen.getByTestId("epic-terminals-panel-add").hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const launched = tabTiles(tabId).filter((tile) => tile.type === "terminal");
    expect(launched).toHaveLength(1);
    const terminal = launched[0];
    expect(terminal.hostId).toBe("host-1");
    expect(launchedTerminalCwd(terminal)).toBe("/work/traycer");
  });

  it("opens and launches on a ready team computer while the pool serves", () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: true,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-1"],
    });
    hostOptionsInputs.hosts = [teamComputerOption("host-1", "Alpha terminal")];

    const tabId = openPicker();
    expect(
      screen.getByTestId("epic-terminals-panel-add").hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    const offeredTeamComputer = screen.getByRole("option", {
      name: /Alpha terminal/,
    });
    expect(offeredTeamComputer).toBeDefined();
    fireEvent.click(offeredTeamComputer);
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const launched = tabTiles(tabId).filter((tile) => tile.type === "terminal");
    expect(launched).toHaveLength(1);
    const terminal = launched[0];
    expect(terminal.hostId).toBe("host-1");
    expect(launchedTerminalCwd(terminal)).toBe("/work/traycer");
  });

  it("offers only directory computers when the pool serves the picker", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: true,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-1"],
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    hostOptionsInputs.hosts = [teamComputerOption("host-1", "Alpha terminal")];

    openPicker();
    fireEvent.click(screen.getByTestId("settings-host-switcher"));

    expect(
      screen.getByTestId("settings-host-switcher-option-host-1").textContent,
    ).toContain("Alpha terminal");
    expect(
      screen.queryByTestId(`settings-host-switcher-option-${POOL_HOST_ID}`),
    ).toBeNull();
  });

  it("keeps a ready Team pin selected when the terminal picker opens", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: true,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-1"],
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    hostOptionsInputs.hosts = [teamComputerOption("host-1", "Alpha terminal")];
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(tabSurfaceKey("new-terminal", tabId), "host-1");
    renderWithClient(
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
    const hostTrigger = screen.getByTestId("settings-host-switcher");
    expect(hostTrigger.textContent).toContain("Alpha terminal");
    fireEvent.click(hostTrigger);
    expect(
      screen
        .getByTestId("settings-host-switcher-option-host-1")
        .getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const launched = tabTiles(tabId).filter((tile) => tile.type === "terminal");
    expect(launched.map((tile) => tile.hostId)).toEqual(["host-1"]);
  });

  it("stages an offered stopped sandbox without waking it, then launches on that destination", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: SANDBOX_HOST,
          kind: "sandbox",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    authority.goCold("host-1");
    authority.goCold(SANDBOX_HOST);

    const stopped = stoppedSandboxOption(SANDBOX_HOST, "Stopped sandbox");
    hostOptionsInputs.hosts = [
      hostScopeOptionFixture({ hostId: "host-1", name: "MacBook" }),
      stopped,
    ];

    const tabId = openPicker();
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.click(screen.getByRole("option", { name: /Stopped sandbox/ }));

    expect(sandboxWake.pick).not.toHaveBeenCalled();
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    expect(readStagedSandbox(surfaceKey)).toMatchObject({
      phase: "staged",
      target: { kind: "existing", hostId: SANDBOX_HOST },
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      SANDBOX_HOST,
    );
    act(() => {
      authority.connectComputer(SANDBOX_HOST);
    });
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));

    const launched = tabTiles(tabId).filter((tile) => tile.type === "terminal");
    expect(launched).toHaveLength(1);
    const terminal = launched[0];
    expect(terminal.hostId).toBe(SANDBOX_HOST);
    expect(launchedTerminalCwd(terminal)).toBe("/home/sandbox");
    expect(sandboxWake.pick).not.toHaveBeenCalled();
  });

  it("does not open from an enabled trigger after the last offered host is removed before render", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: SANDBOX_HOST,
          kind: "sandbox",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    authority.goCold(SANDBOX_HOST);

    hostOptionsInputs.hosts = [
      stoppedSandboxOption(SANDBOX_HOST, "Stopped sandbox"),
    ];
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const renderPicker = () => (
      <TooltipProvider>
        <NewTerminalPicker epicId="epic-1" tabId={tabId} onLaunched={null} />
      </TooltipProvider>
    );
    const mounted = renderWithClient(renderPicker());
    const trigger = screen.getByRole("button", { name: "New terminal" });
    expect(trigger.matches(":disabled")).toBe(false);

    hostOptionsInputs.hosts = [];
    fireEvent.click(trigger);

    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
    expect(sandboxWake.pick).not.toHaveBeenCalled();
    mounted.rerender(renderPicker());
    expect(trigger.matches(":disabled")).toBe(true);
  });

  it("closes the tab's open picker, popover and phone dialog alike, when the staged sandbox's terminal launches", () => {
    const tabId = openPicker();
    expect(screen.getByTestId("new-terminal-picker-popover")).toBeDefined();
    const dialogClosed = vi.fn();
    const unsubscribe = subscribeStagedTerminalLaunch(tabId, dialogClosed);
    onTestFinished(unsubscribe);
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, {
      kind: "existing",
      hostId: SANDBOX_HOST,
      sandboxId: "sbx-1",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    store.report(surfaceKey, {
      phase: "handoff",
      createdHostId: SANDBOX_HOST,
      sendTaken: true,
    });
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(surfaceKey, SANDBOX_HOST);

    renderWithClient(
      <NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />,
    );

    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
    expect(dialogClosed).toHaveBeenCalledTimes(1);
  });

  it("withdraws the terminal handoff on Escape while its directory is still loading", async () => {
    const tabId = openPicker();
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    sandboxDirectoryReady = false;
    const { auth, deps } = stagedSandboxHarness({}, true, Date.now());
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const handoff = <NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />;
    const { rerender } = renderWithClient(handoff);
    await act(async () => {
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, PERSONAL_NEW);
      store.report(surfaceKey, { sendTaken: true });
      await runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        deps,
      );
    });
    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
    expect(tabTiles(tabId).filter((tile) => tile.type === "terminal")).toEqual(
      [],
    );

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    sandboxDirectoryReady = true;
    rerender(<NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />);
    expect(tabTiles(tabId).filter((tile) => tile.type === "terminal")).toEqual(
      [],
    );
    expect(stop).not.toHaveBeenCalled();
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      SANDBOX_HOST,
    );
  });

  it("stops a known create on explicit Escape and does not launch it after settings resolve", async () => {
    const tabId = openPicker();
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer =
      Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
    onTestFinished(() => settingsAnswer.resolve(LEGACY_READY_SETTINGS));
    const { auth, deps } = stagedSandboxHarness(
      {
        lists: [
          listOf(
            row({ state: "awake", guestConfigured: true, phase: "ready" }),
          ),
        ],
      },
      true,
      Date.now(),
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const onStagedTerminalLaunch = vi.fn();
    const unsubscribe = subscribeStagedTerminalLaunch(
      tabId,
      onStagedTerminalLaunch,
    );
    onTestFinished(unsubscribe);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    const running = runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      {
        ...deps,
        readSettings: () => {
          settingsRequested.resolve();
          return settingsAnswer.promise;
        },
      },
    );
    await settingsRequested.promise;
    expect(readStagedSandbox(surfaceKey)?.createdSandboxId).toBe(
      created.accepted.sandboxId,
    );
    renderWithClient(
      <NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />,
    );

    fireEvent.keyDown(document, { key: "Escape" });

    await vi.waitFor(() => {
      expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
      const mutation = deps.queryClient.getMutationCache().find({
        mutationKey: sandboxMutationKeys.releaseStop(
          created.accepted.sandboxId,
        ),
      });
      expect(mutation?.state.status).toBe("success");
    });
    expect(stop).toHaveBeenCalledExactlyOnceWith(
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );

    await act(async () => {
      settingsAnswer.resolve(LEGACY_READY_SETTINGS);
      await running;
    });

    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(onStagedTerminalLaunch).not.toHaveBeenCalled();
    expect(tabTiles(tabId).filter((tile) => tile.type === "terminal")).toEqual(
      [],
    );
  });

  it("opens a popover with the host section and workspace rows", () => {
    openPicker();

    expect(screen.getByTestId("new-terminal-picker-popover")).toBeDefined();
    expect(screen.getByText("Open a terminal")).toBeDefined();
    expect(
      screen.getByText(
        "The terminal lives on the computer you pick, for its lifetime.",
      ),
    ).toBeDefined();
    expect(
      screen.getByTestId("host-workspace-selector-host-section"),
    ).toBeDefined();
    // The host section is now a collapsed switcher trigger, not a flat row
    // list - its rows are one click away, not asserted here.
    const hostTrigger = screen.getByTestId("settings-host-switcher");
    expect(hostTrigger.getAttribute("aria-label")).toBe("Host: MacBook");
    const workspacesHeader = screen.getByText("Folders");
    const search = screen.getByRole("combobox");
    expect(screen.getAllByText("Folders")).toHaveLength(1);
    expect(
      workspacesHeader.compareDocumentPosition(search) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const primaryOption = screen.getByRole("option", {
      name: /traycer.*main/i,
    });
    expect(primaryOption).toBeDefined();
    expect(primaryOption.className).toContain("cursor-pointer");
    expect(screen.getByRole("option", { name: /feature-x/i })).toBeDefined();
    expect(screen.getByText("/work/traycer-wt/feature-x")).toBeDefined();
    // The primary workspace is auto-selected on open, so Launch is ready.
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(primaryOption.dataset.checked).toBe("true");
    expect(
      screen.getByRole("option", { name: /feature-x/i }).dataset.checked,
    ).toBeUndefined();
  });

  it("blocks Launch and its shortcut while the folder search has no matches", async () => {
    const tabId = openPicker();
    const search = screen.getByRole("combobox");
    fireEvent.change(search, { target: { value: "zz-no-matching-folder" } });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(screen.getByText("Choose a matching folder.")).toBeDefined();
    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(
      tabTiles(tabId).filter((tile) => tile.type === "terminal"),
    ).toHaveLength(0);
    fireEvent.change(search, { target: { value: "" } });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it("does not launch a hidden selection when only a checking folder matches", async () => {
    bindingsQuery.current = {
      data: {
        rows: [
          makeRow("host-1", "/work/traycer", "main", null),
          {
            ...makeRow(
              "host-2",
              "/work/checking",
              "checking",
              "missing_worktree_path",
            ),
            isGitResolvePending: true,
          },
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: retryBindings,
    };
    const tabId = openPicker();
    const search = screen.getByRole("combobox");
    fireEvent.change(search, { target: { value: "checking" } });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(
      screen
        .getByRole("option", { name: /checking/i })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen.getByText("Choose a matching folder.").getAttribute("role"),
    ).toBe("status");
    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(
      tabTiles(tabId).filter((tile) => tile.type === "terminal"),
    ).toHaveLength(0);
    fireEvent.change(search, { target: { value: "" } });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it("requires choosing an available search result before launching it", async () => {
    const tabId = openPicker();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "feature-x" },
    });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("option", { name: /feature-x/i }));
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));
    expect(
      tabTiles(tabId)
        .filter((tile) => tile.type === "terminal")
        .map(launchedTerminalCwd),
    ).toEqual(["/work/traycer-wt/feature-x"]);
  });

  it("gates Launch and offers a manual Retry after directory availability fails", () => {
    const loadedBindings = bindingsQuery.current;
    if (loadedBindings === null) throw new Error("expected loaded bindings");
    bindingsQuery.current = {
      data: loadedBindings.data,
      isPending: false,
      isError: true,
      refetch: retryBindings,
    };
    openPicker();

    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toBeDefined();
    expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(retry);
    expect(retryBindings).toHaveBeenCalledTimes(1);
  });

  it("disables the folder Retry after its ready owner leaves, then restores it with that computer", () => {
    const loadedBindings = bindingsQuery.current;
    if (loadedBindings === null) throw new Error("expected loaded bindings");
    bindingsQuery.current = {
      data: loadedBindings.data,
      isPending: false,
      isError: true,
      refetch: retryBindings,
    };
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      authenticatedSessions: true,
      readyComputers: ["host-1"],
    });
    openPicker();

    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.hasAttribute("disabled")).toBe(false);
    act(() => {
      authority.goCold("host-1");
    });
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    fireEvent.keyDown(retry, { key: "Enter", code: "Enter" });
    fireEvent.keyUp(retry, { key: "Enter", code: "Enter" });
    expect(retryBindings).not.toHaveBeenCalled();

    act(() => {
      authority.connectComputer("host-1");
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    });
    expect(retry.hasAttribute("disabled")).toBe(false);
    fireEvent.click(retry);
    expect(retryBindings).toHaveBeenCalledTimes(1);
  });

  it("offers Retry for partial availability and shows a spinner while fetching", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          makeRow("host-1", "/work/verified", "main", null),
          {
            ...makeRow(
              "host-2",
              "/work/unverified",
              "unverified",
              "missing_worktree_path",
            ),
            isGitResolvePending: true,
          },
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
      isFetching: true,
      refetch: retryBindings,
    };
    openPicker();

    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.textContent).toContain("Retry");
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByTestId("terminal-workspace-retry-spinner"),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("preserves the open picker when its panel header remounts", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const picker = (key: string) => (
      <TooltipProvider>
        <NewTerminalPicker
          key={key}
          epicId="epic-1"
          tabId={tabId}
          onLaunched={null}
        />
      </TooltipProvider>
    );
    const { rerender } = renderWithClient(picker("collapsed-header"));

    fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
    rerender(picker("expanded-header"));

    expect(screen.getByTestId("new-terminal-picker-popover")).toBeDefined();
  });

  it("auto-selects the primary workspace even when it is not the first row", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          makeRow("host-2", "/work/traycer-wt/feature-x", "feature-x", null),
          makeRow("host-1", "/work/traycer", "main", null),
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    openPicker();

    expect(
      screen.getByRole("option", { name: /traycer.*main/i }).dataset.checked,
    ).toBe("true");
    expect(
      screen.getByRole("option", { name: /feature-x/i }).dataset.checked,
    ).toBeUndefined();
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("falls back to the first selectable row when the primary is disabled", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          makeRow("host-1", "/work/traycer", "main", "missing_worktree_path"),
          makeRow("host-2", "/work/traycer-wt/feature-x", "feature-x", null),
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    openPicker();

    // The primary row is disabled ("missing"), so it cannot be selected; the
    // next selectable row is auto-selected as the fallback.
    expect(
      screen.getByRole("option", { name: /feature-x/i }).dataset.checked,
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("launches the fallback row when the primary is missing", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          makeRow("host-1", "/work/traycer", "main", "missing_worktree_path"),
          makeRow("host-2", "/work/traycer-wt/feature-x", "feature-x", null),
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    const tabId = openPicker();

    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(1);
    expect(terminals[0].hostId).toBe("host-2");
    expect(launchedTerminalCwd(terminals[0])).toBe(
      "/work/traycer-wt/feature-x",
    );
    expect(isHostEpicTerminalRef(terminals[0])).toBe(true);
    expect(
      hasTerminalPendingCreate(
        useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
        terminals[0].hostId,
        terminals[0].id,
      ),
    ).toBe(true);
  });

  it("launches the selected terminal with Cmd+Enter", () => {
    const tabId = openPicker();

    const launchButton = screen.getByRole("button", { name: "Launch" });
    expect(launchButton.textContent).toContain(modLabel());
    expect(launchButton.textContent).toContain("↵");

    fireEvent.keyDown(window, { key: "Enter", metaKey: true });

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(1);
    expect(terminals[0].hostId).toBe("host-1");
    expect(launchedTerminalCwd(terminals[0])).toBe("/work/traycer");
    expect(isHostEpicTerminalRef(terminals[0])).toBe(true);
  });

  it("shows failed setup as a non-blocking warning and launches that worktree", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          {
            ...makeRow(
              "host-1",
              "/work/traycer-wt/feature-x",
              "feature-x",
              null,
            ),
            setupState: "failed",
          },
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    const tabId = openPicker();

    const option = screen.getByRole("option", { name: /feature-x/i });
    const warning = within(option).getByText("setup failed");
    expect(warning.getAttribute("data-status-tone")).toBe("warning");
    expect(warning.getAttribute("aria-label")).toContain(
      "worktree is still usable",
    );
    expect(option.className).toContain("cursor-pointer");
    expect(option.dataset.checked).toBe("true");
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(1);
    expect(launchedTerminalCwd(terminals[0])).toBe(
      "/work/traycer-wt/feature-x",
    );
  });

  it("launches immediately after creation while setup is still running", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          {
            ...makeRow(
              "host-1",
              "/work/traycer-wt/feature-x",
              "feature-x",
              // Compatibility with an older host that still projected setup
              // progress as a disabled reason.
              "setup_running",
            ),
            // The legacy disabled reason remains authoritative when a mixed
            // host/client deployment has not converged on setupState yet.
            setupState: "not_required",
          },
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    const tabId = openPicker();

    const option = screen.getByRole("option", { name: /feature-x/i });
    const progress = within(option).getByText("setting up");
    expect(progress.getAttribute("data-status-tone")).toBe("neutral");
    expect(progress.getAttribute("aria-label")).toContain(
      "ready to use while setup continues",
    );
    expect(option.dataset.checked).toBe("true");
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    expect(
      tabTiles(tabId).some(
        (tile) =>
          tile.type === "terminal" &&
          launchedTerminalCwd(tile) === "/work/traycer-wt/feature-x",
      ),
    ).toBe(true);
  });

  it("shows legacy setup-pending status while keeping the row selectable", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          {
            ...makeRow(
              "host-1",
              "/work/traycer-wt/feature-x",
              "feature-x",
              "setup_pending",
            ),
            setupState: "not_required",
          },
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    openPicker();

    const option = screen.getByRole("option", { name: /feature-x/i });
    const pending = within(option).getByText("setup pending");
    expect(pending.getAttribute("data-status-tone")).toBe("neutral");
    expect(option.className).toContain("cursor-pointer");
    expect(option.dataset.checked).toBe("true");
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("selects nothing and keeps Launch disabled when every row is disabled", () => {
    bindingsQuery.current = {
      data: {
        rows: [
          {
            ...makeRow("host-1", "/work/traycer", "main", "setup_pending"),
            setupState: "pending",
            isGitRepo: false,
          },
          {
            ...makeRow(
              "host-2",
              "/work/traycer-wt/feature-x",
              "feature-x",
              "setup_running",
            ),
            setupState: "running",
            isGitRepo: false,
          },
        ],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    openPicker();

    expect(
      screen
        .getAllByRole("option")
        .every((option) => option.dataset.checked === undefined),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("shows no folder list and launches in the computer's default folder when the task has no folders", () => {
    bindingsQuery.current = {
      data: { rows: [], folderlessCwd: "/Users/tgill" },
      isPending: false,
      isError: false,
    };
    const tabId = openPicker();

    expect(screen.queryByRole("region", { name: "Folders" })).toBeNull();
    expect(
      screen.queryByText(
        "No folders available. Add a folder to this task first.",
      ),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(1);
    expect(terminals[0].hostId).toBe("host-1");
    expect(launchedTerminalCwd(terminals[0])).toBe("/Users/tgill");
    expect(isHostEpicTerminalRef(terminals[0])).toBe(true);
  });

  it("keeps Launch disabled while workspace bindings are loading", () => {
    bindingsQuery.current = {
      data: undefined,
      isPending: true,
      isError: false,
    };
    const tabId = openPicker();

    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(0);
  });

  it("keeps the empty folder list and Launch disabled when the host cannot resolve a folderless cwd", () => {
    // A v1.0 host predates folderless workspaces; the bridged response
    // carries `folderlessCwd: null`.
    bindingsQuery.current = {
      data: { rows: [], folderlessCwd: null },
      isPending: false,
      isError: false,
    };
    const tabId = openPicker();

    expect(screen.getByRole("region", { name: "Folders" })).toBeDefined();
    expect(
      screen.getByText(
        "No folders available. Add a folder to this task first.",
      ),
    ).toBeDefined();
    expect(
      screen.getByTestId("new-terminal-folderless-cwd-error"),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(0);

    // Capability-gated off by default.
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));

    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't resolve terminal directory",
        message: "The terminal working directory could not be resolved.",
        code: null,
        source: "New terminal",
      },
    });
  });

  it("selects a workspace without creating a terminal on a single click", () => {
    const tabId = openPicker();

    fireEvent.click(screen.getByRole("option", { name: /feature-x/i }));

    const tiles = tabTiles(tabId);
    expect(tiles.filter((tile) => tile.type === "terminal")).toHaveLength(0);
    expect(screen.queryByTestId("new-terminal-picker-popover")).not.toBeNull();
    const worktreeOption = screen.getByRole("option", { name: /feature-x/i });
    const primaryOption = screen.getByRole("option", {
      name: /traycer.*main/i,
    });
    expect(worktreeOption.dataset.checked).toBe("true");
    expect(primaryOption.dataset.checked).toBeUndefined();
    expect(
      screen.getByRole("button", { name: "Launch" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("launches a terminal bound to the selected row's host and cwd", () => {
    const tabId = openPicker();

    fireEvent.click(screen.getByRole("option", { name: /feature-x/i }));
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const tiles = tabTiles(tabId);
    const terminals = tiles.filter((tile) => tile.type === "terminal");
    expect(terminals).toHaveLength(1);
    expect(terminals[0].hostId).toBe("host-2");
    expect(launchedTerminalCwd(terminals[0])).toBe(
      "/work/traycer-wt/feature-x",
    );
    expect(terminals[0].name).toBe("New Terminal");
    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
  });

  it("does not create a terminal when workspaces fail to load", () => {
    bindingsQuery.current = {
      data: undefined,
      isPending: false,
      isError: true,
    };
    const tabId = openPicker();

    expect(screen.getByText("Failed to load folders.")).toBeDefined();

    const tiles = tabTiles(tabId);
    expect(tiles.filter((tile) => tile.type === "terminal")).toHaveLength(0);
  });

  it("pins the surface host without creating a tile when a host row is clicked", () => {
    const tabId = openPicker();

    // The host row is one click behind the switcher trigger now.
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByTestId("settings-host-switcher-option-host-1"));

    expect(selectById).not.toHaveBeenCalled();
    const surfaceKey = Object.keys(
      useSurfaceHostSelectionStore.getState().selections,
    )[0];
    expect(surfaceKey).toMatch(/^new-terminal/);
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "host-1",
    );
    const tiles = tabTiles(tabId);
    expect(tiles.filter((tile) => tile.type === "terminal")).toHaveLength(0);
  });

  it("focuses the workspace search input on open", () => {
    openPicker();

    expect(document.activeElement).toBe(screen.getByRole("combobox"));
  });

  it("navigates and selects rows with arrow keys without leaving the input", () => {
    openPicker();

    const input = screen.getByRole("combobox");
    expect(document.activeElement).toBe(input);

    // Arrow off the auto-selected primary onto the next row, then commit with
    // Enter - all while focus stays in the search input (cmdk owns this).
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(
      screen.getByRole("option", { name: /feature-x/i }).dataset.checked,
    ).toBe("true");
    expect(
      screen.getByRole("option", { name: /traycer.*main/i }).dataset.checked,
    ).toBeUndefined();
    expect(document.activeElement).toBe(input);
  });
});

describe("<NewTerminalPicker /> focus-loss dismissal (MED4)", () => {
  beforeEach(() => {
    cleanup();
    resetCanvas();
    usePanelHeaderMenuStore.setState({ openBySurfaceKey: {} });
    stubLoadedBindings();
  });

  afterEach(() => {
    useStagedSandboxStore.setState({ bySurface: {} });
    useSurfaceHostSelectionStore.getState().resetForTests();
  });

  function paneUi(focused: boolean, tabId: string) {
    return (
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        <PaneVisibilityContext.Provider value>
          <TooltipProvider>
            <NewTerminalPicker
              epicId="epic-1"
              tabId={tabId}
              onLaunched={null}
            />
          </TooltipProvider>
        </PaneVisibilityContext.Provider>
      </PaneSurfaceActivityContext.Provider>
    );
  }

  it("keeps a known create on pane focus loss while dismissing the picker", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const { rerender } = renderWithClient(paneUi(true, tabId));
    fireEvent.click(screen.getByTestId("epic-terminals-panel-add"));
    expect(screen.queryByTestId("new-terminal-picker-popover")).not.toBeNull();
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer =
      Promise.withResolvers<typeof LEGACY_READY_SETTINGS>();
    onTestFinished(() => settingsAnswer.resolve(LEGACY_READY_SETTINGS));
    const { auth, deps } = stagedSandboxHarness(
      {
        lists: [
          listOf(
            row({ state: "awake", guestConfigured: true, phase: "ready" }),
          ),
        ],
      },
      true,
      Date.now(),
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    const running = runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      {
        ...deps,
        readSettings: () => {
          settingsRequested.resolve();
          return settingsAnswer.promise;
        },
      },
    );
    await settingsRequested.promise;
    renderWithClient(
      <NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />,
    );

    // Pane backgrounded (e.g. a native/deep-link activation of the partner).
    act(() => {
      rerender(paneUi(false, tabId));
    });
    expect(screen.queryByTestId("new-terminal-picker-popover")).toBeNull();
    expect(readStagedSandbox(surfaceKey)?.createdSandboxId).toBe(
      created.accepted.sandboxId,
    );
    expect(stop).not.toHaveBeenCalled();
    await act(async () => {
      settingsAnswer.resolve(LEGACY_READY_SETTINGS);
      await running;
    });
    await vi.waitFor(() => {
      expect(
        tabTiles(tabId).filter((tile) => tile.type === "terminal"),
      ).toHaveLength(1);
    });
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    expect(
      tabTiles(tabId).filter((tile) => tile.type === "terminal"),
    ).toHaveLength(1);
  });
});
