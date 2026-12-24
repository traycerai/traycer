import { IDLE_WAKE_GUARD } from "@/hooks/sandboxes/__tests__/sandbox-wake-guard-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useState, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

/**
 * The phone "New terminal" dialog, on its two contracts:
 *
 * 1. Geometry - header, one scrolled region, and the Launch bar pinned outside
 *    it under a viewport height cap, so Launch cannot end up below the fold.
 * 2. Focus - the dialog and the picker body used to disagree about it. The
 *    dialog declined Radix's open-autofocus precisely so the workspace search
 *    could claim focus, and the search claimed it unconditionally, which on a
 *    touch device raises a keyboard over a two-tap pick. The pointer decides
 *    now, and the two halves move together.
 */

const bindingsQuery = vi.hoisted(() => ({
  current: null as {
    readonly data:
      | {
          readonly rows: WorktreeBindingSelectorRowV12[];
          readonly folderlessCwd: string | null;
        }
      | undefined;
    readonly isPending: boolean;
    readonly isError: boolean;
  } | null,
}));
const sandboxHost = vi.hoisted(() => ({ id: "sbx-host" }));
const hostOptionsInputs = vi.hoisted(() => ({
  hosts: null as HostScopeOption[] | null,
  bindToAuthority: false,
}));
const sandboxWake = vi.hoisted(() => ({ pick: vi.fn() }));
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPick: sandboxWake.pick,
}));

vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpic: () => bindingsQuery.current,
  useWorktreeListBindingsForEpicForClient: () => bindingsQuery.current,
  useTerminalWorkspaceBindings: () => bindingsQuery.current,
  useTerminalWorkspaceBindingsForClient: (input: {
    readonly client: unknown;
    readonly enabled: boolean;
  }) => {
    if (hostOptionsInputs.bindToAuthority && !input.enabled) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        isFetching: false,
      };
    }
    if (input.client === sandboxHost.id) {
      return {
        data: { rows: [], folderlessCwd: "/home/sandbox" },
        isPending: false,
        isError: false,
        isFetching: false,
      };
    }
    return bindingsQuery.current;
  },
}));

// Keep task discovery inert while exercising the real stage store and picker.
vi.mock(
  "@/components/composer/use-sandbox-staging",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/composer/use-sandbox-staging")
    >()),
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
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/composer/use-staged-sandbox-send")
    >()),
    useStagedSandboxSend: () => ({
      admitsStart: () => true,
      startGuard: IDLE_WAKE_GUARD,
      intercept: () => false,
      line: null,
    }),
  }),
);
// No sandbox is staged here, so the picker names no sandbox host to read.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === sandboxHost.id || hostId === "host-new" ? { hostId } : null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === sandboxHost.id || hostId === "host-new" ? hostId : null,
}));
vi.mock("@/lib/host/transport-key", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/transport-key")>();
  return {
    ...actual,
    dialableHostEndpoint: (
      entry: Parameters<typeof actual.dialableHostEndpoint>[0],
    ) =>
      entry?.hostId === "host-new"
        ? "staged-sandbox-endpoint"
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

// The host list is not what this suite is about; mocking at the option
// boundary is the same shape the sidebar picker's suite uses.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: hostOptionsInputs.hosts ?? [
          hostScopeOptionFixture({ hostId: "host-1", name: "MacBook" }),
        ],
      }),
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));

vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...actual,
    useEffectiveHostId: () => {
      const hostId = actual.useEffectiveHostId();
      return hostOptionsInputs.bindToAuthority ? hostId : "host-1";
    },
    useDerivedEffectiveHostId: () => {
      const hostId = actual.useEffectiveHostId();
      return hostOptionsInputs.bindToAuthority ? hostId : "host-1";
    },
  };
});

vi.mock("@/lib/host", async () => ({
  ...(await vi.importActual<typeof import("@/lib/host")>("@/lib/host")),
  useHostBinding: () => ({
    auth: null,
    directory: {
      refresh: () => Promise.resolve([]),
      selectById: () => undefined,
      findById: () => null,
      onChange: () => ({ dispose() {} }),
      isRefreshing: () => false,
      onRefreshStateChange: () => ({ dispose: () => undefined }),
      getLocalHostId: () => null,
    },
  }),
  useAuthService: () => null,
}));

import { MobileNewTerminalDialog } from "../mobile-new-terminal-dialog";
import { SwitcherNewTerminalRow } from "../switcher-create-actions";
import { NewTerminalStagedHandoff } from "@/components/epic-canvas/sidebar/new-terminal-staged-handoff";
import { notifyStagedTerminalLaunch } from "@/components/epic-canvas/sidebar/new-terminal-staged-launch";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { hasTerminalPendingCreate } from "@/lib/terminals/pending-create-identity";
import { paneTabRefs } from "@/stores/epics/canvas/actions";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isHostEpicTerminalRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  EPIC_TERMINAL_DURABLE_CREATE_DEFAULT_COLS,
  EPIC_TERMINAL_DURABLE_CREATE_DEFAULT_ROWS,
  peekEpicTerminalDurableCreate,
  resetEpicTerminalDurableCreatesForTests,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  created,
  harness as stagedSandboxHarness,
  LEGACY_READY_SETTINGS,
  listOf,
  PERSONAL_NEW,
  row,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

const SEARCH_PLACEHOLDER = "Search repo, branch, or path…";

function makeRow(
  hostId: string,
  runningDir: string,
  branch: string,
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
    disabledReason: null,
    sources: [],
    isGitResolvePending: false,
  };
}

function stoppedSandboxOption(hostId: string, name: string): HostScopeOption {
  const item: HostListItem = {
    hostId,
    displayName: name,
    platform: "linux",
    kind: "sandbox",
    publicKey: "pk",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "offline",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    sandboxState: "stopped",
    sandboxFrozen: false,
    owner: { kind: "user", id: "user-test" },
  };
  return hostScopeOptionFixture({
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    registered: true,
    kind: "sandbox",
    item,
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

function renderDialog(): void {
  render(
    <MobileNewTerminalDialog
      epicId="epic-1"
      tabId="tab-1"
      open
      onOpenChange={() => undefined}
      onLaunched={null}
    />,
    { wrapper: TestProviders },
  );
}

function resetCanvas(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
}

/**
 * Opens a real epic tab in the canvas store (rather than the literal `"tab-1"`
 * the geometry/focus tests use) so `handleLaunch`'s `openTile` call lands a
 * real tile the store can be inspected for, the same setup the desktop
 * `NewTerminalPicker` launch suite uses.
 */
function renderDialogForLaunch(): {
  readonly tabId: string;
  readonly onOpenChange: Mock<(open: boolean) => void>;
} {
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
    pool: "disabled",
  });
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
  const onOpenChange = vi.fn();
  render(
    <MobileNewTerminalDialog
      epicId="epic-1"
      tabId={tabId}
      open
      onOpenChange={onOpenChange}
      onLaunched={null}
    />,
    { wrapper: TestProviders },
  );
  return { tabId, onOpenChange };
}

function renderNewTerminalRowForLaunch(): {
  readonly tabId: string;
  readonly onClose: Mock<() => void>;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
  const onClose = vi.fn();
  render(
    <SwitcherNewTerminalRow epicId="epic-1" tabId={tabId} onClose={onClose} />,
    { wrapper: TestProviders },
  );
  return { tabId, onClose };
}

function DismissibleDialog(props: {
  readonly tabId: string;
  readonly onOpenChange: Mock<(open: boolean) => void>;
  readonly onLaunched: (() => void) | null;
}): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <MobileNewTerminalDialog
      epicId="epic-1"
      tabId={props.tabId}
      open={open}
      onOpenChange={(nextOpen) => {
        props.onOpenChange(nextOpen);
        setOpen(nextOpen);
      }}
      onLaunched={props.onLaunched}
    />
  );
}

function renderDialogForDismissal(onLaunched: (() => void) | null): {
  readonly tabId: string;
  readonly onOpenChange: Mock<(open: boolean) => void>;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
  const onOpenChange = vi.fn();
  render(
    <DismissibleDialog
      tabId={tabId}
      onOpenChange={onOpenChange}
      onLaunched={onLaunched}
    />,
    { wrapper: TestProviders },
  );
  return { tabId, onOpenChange };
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

/**
 * The global test shim answers every media query with `matches: false`, which
 * is the fine-pointer arm. This narrows the coarse-pointer query alone so the
 * rest of the app's queries keep the shim's answer.
 */
function stubCoarsePointer(coarse: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

describe("<MobileNewTerminalDialog />", () => {
  beforeEach(() => {
    bindingsQuery.current = {
      data: {
        rows: [makeRow("host-1", "/work/traycer", "main")],
        folderlessCwd: "/Users/tgill",
      },
      isPending: false,
      isError: false,
    };
    stubCoarsePointer(false);
    resetCanvas();
    hostOptionsInputs.hosts = null;
    hostOptionsInputs.bindToAuthority = false;
    sandboxWake.pick.mockReset();
    useSelectionAuthorityStore.getState().reset();
    useStagedSandboxStore.setState({ bySurface: {} });
    useSurfaceHostSelectionStore.getState().resetForTests();
  });

  afterEach(() => {
    bindingsQuery.current = null;
    cleanup();
    resetEpicTerminalDurableCreatesForTests();
    useSelectionAuthorityStore.getState().reset();
    useStagedSandboxStore.setState({ bySurface: {} });
    useSurfaceHostSelectionStore.getState().resetForTests();
  });

  it("closes, and closes the sheet, when its tab launches the staged sandbox's terminal", () => {
    const onOpenChange = vi.fn();
    const onLaunched = vi.fn();
    render(
      <MobileNewTerminalDialog
        epicId="epic-1"
        tabId="tab-1"
        open
        onOpenChange={onOpenChange}
        onLaunched={onLaunched}
      />,
      { wrapper: TestProviders },
    );

    notifyStagedTerminalLaunch("tab-2");
    expect(onOpenChange).not.toHaveBeenCalled();

    notifyStagedTerminalLaunch("tab-1");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onLaunched).toHaveBeenCalledTimes(1);
  });

  it("stops a known create on explicit dialog dismissal and never launches it later", async () => {
    const onLaunched = vi.fn();
    const { tabId, onOpenChange } = renderDialogForDismissal(onLaunched);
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
    expect(readStagedSandbox(surfaceKey)?.createdSandboxId).toBe(
      created.accepted.sandboxId,
    );
    render(<NewTerminalStagedHandoff epicId="epic-1" tabId={tabId} />, {
      wrapper: TestProviders,
    });

    fireEvent.keyDown(document, { key: "Escape" });

    await vi.waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(
        screen.queryByTestId("mobile-epic-new-terminal-dialog"),
      ).toBeNull();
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
    expect(onLaunched).not.toHaveBeenCalled();
    expect(tabTiles(tabId).filter((tile) => tile.type === "terminal")).toEqual(
      [],
    );
  });

  it("caps its height and pins Launch outside the scrolled region", () => {
    renderDialog();

    const dialog = screen.getByTestId("mobile-epic-new-terminal-dialog");
    expect(
      screen.getAllByRole("heading", { name: "New terminal" }),
    ).toHaveLength(1);
    expect(screen.getByText("Open a terminal")).toBeDefined();
    expect(
      screen.getByText(
        "The terminal lives on the computer you pick, for its lifetime.",
      ),
    ).toBeDefined();
    expect(screen.getByText("Folders")).toBeDefined();
    expect(dialog.className).toContain("max-h-[min(86dvh,calc(100dvh-2rem))]");
    expect(dialog.className).toContain("grid-rows-[auto_minmax(0,1fr)_auto]");

    const scroller = screen.getByTestId("new-terminal-picker-scroller");
    expect(scroller.className).toContain("overflow-y-auto");
    expect(scroller.contains(screen.getByTestId("worktree-folder-list"))).toBe(
      true,
    );
    // The whole point of the split: the host and folder pick can run long, and
    // Launch still cannot be scrolled away from.
    expect(
      scroller.contains(screen.getByRole("button", { name: "Launch" })),
    ).toBe(false);
  });

  it("focuses the workspace search when a fine pointer is driving", () => {
    renderDialog();

    expect(document.activeElement).toBe(
      screen.getByPlaceholderText(SEARCH_PLACEHOLDER),
    );
  });

  it("leaves the workspace search alone on a coarse pointer", () => {
    stubCoarsePointer(true);
    renderDialog();

    const search = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    expect(document.activeElement).not.toBe(search);
    // Focus still has to land inside the dialog - declining the search's claim
    // is not a licence to strand it on a trigger outside the focus scope.
    expect(
      screen
        .getByTestId("mobile-epic-new-terminal-dialog")
        .contains(document.activeElement),
    ).toBe(true);
  });

  /**
   * Desktop's `NewTerminalPicker.handleLaunch` mints the tile through
   * `mintNewEpicTerminalTile`, which - beyond building the ref - marks the
   * canvas store's pending-create identity and accepts a durable create job
   * so a tab remount can't cancel the in-flight terminal.plain.create. The
   * phone dialog's `handleLaunch` must do the same for its launched tile to
   * ever leave "Starting terminal session."
   */
  it("marks the store pending identity and accepts a durable create job when a workspace terminal launches", () => {
    const { tabId, onOpenChange } = renderDialogForLaunch();

    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(1);
    const terminal = terminals[0];
    expect(isHostEpicTerminalRef(terminal)).toBe(true);
    expect(terminal.hostId).toBe("host-1");
    expect(launchedTerminalCwd(terminal)).toBe("/work/traycer");
    expect(onOpenChange).toHaveBeenCalledWith(false);

    expect(
      hasTerminalPendingCreate(
        useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
        terminal.hostId,
        terminal.id,
      ),
    ).toBe(true);

    const durableJob = peekEpicTerminalDurableCreate(
      terminal.hostId,
      terminal.id,
    );
    expect(durableJob).not.toBeNull();
    expect(durableJob?.request).toEqual({
      hostId: terminal.hostId,
      terminalId: terminal.id,
      epicId: "epic-1",
      cwd: "/work/traycer",
      cols: EPIC_TERMINAL_DURABLE_CREATE_DEFAULT_COLS,
      rows: EPIC_TERMINAL_DURABLE_CREATE_DEFAULT_ROWS,
    });
  });

  it("keeps the phone New terminal row disabled and inert on a cold pool with no launch path", () => {
    mountTestSelectionAuthority({ hosts: [] });
    renderNewTerminalRowForLaunch();

    const newTerminal = screen.getByRole("button", { name: "New terminal" });
    expect(newTerminal.matches(":disabled")).toBe(true);
    fireEvent.click(newTerminal);
    fireEvent.keyDown(newTerminal, { key: "Enter" });
    expect(screen.queryByTestId("mobile-epic-new-terminal-dialog")).toBeNull();
  });

  it("stages an offered stopped sandbox without waking it, then launches on that destination", () => {
    hostOptionsInputs.bindToAuthority = true;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-1",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: sandboxHost.id,
          kind: "sandbox",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    authority.goCold("host-1");
    authority.goCold(sandboxHost.id);

    const stopped = stoppedSandboxOption(sandboxHost.id, "Stopped sandbox");
    hostOptionsInputs.hosts = [
      hostScopeOptionFixture({ hostId: "host-1", name: "MacBook" }),
      stopped,
    ];
    const { tabId, onClose } = renderNewTerminalRowForLaunch();

    const newTerminal = screen.getByRole("button", { name: "New terminal" });
    expect(newTerminal.hasAttribute("disabled")).toBe(false);
    fireEvent.click(newTerminal);
    expect(screen.getByTestId("mobile-epic-new-terminal-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.click(screen.getByRole("option", { name: /Stopped sandbox/ }));

    expect(sandboxWake.pick).not.toHaveBeenCalled();
    const surfaceKey = tabSurfaceKey("new-terminal", tabId);
    expect(readStagedSandbox(surfaceKey)).toMatchObject({
      phase: "staged",
      target: { kind: "existing", hostId: sandboxHost.id },
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      sandboxHost.id,
    );
    expect(
      tabTiles(tabId).filter((tile) => tile.type === "terminal"),
    ).toHaveLength(0);

    act(() => {
      authority.connectComputer(sandboxHost.id);
    });
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));

    const launched = tabTiles(tabId).filter((tile) => tile.type === "terminal");
    expect(launched).toHaveLength(1);
    const terminal = launched[0];
    expect(terminal.hostId).toBe(sandboxHost.id);
    expect(launchedTerminalCwd(terminal)).toBe("/home/sandbox");
    expect(onClose).toHaveBeenCalledOnce();
    expect(sandboxWake.pick).not.toHaveBeenCalled();
  });

  it("marks the store pending identity and accepts a durable create job for a folderless launch", () => {
    bindingsQuery.current = {
      data: { rows: [], folderlessCwd: "/Users/tgill" },
      isPending: false,
      isError: false,
    };
    const { tabId } = renderDialogForLaunch();

    fireEvent.click(screen.getByRole("button", { name: "Launch" }));

    const terminals = tabTiles(tabId).filter(
      (tile) => tile.type === "terminal",
    );
    expect(terminals).toHaveLength(1);
    const terminal = terminals[0];
    expect(terminal.hostId).toBe("host-1");
    expect(launchedTerminalCwd(terminal)).toBe("/Users/tgill");

    expect(
      hasTerminalPendingCreate(
        useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
        terminal.hostId,
        terminal.id,
      ),
    ).toBe(true);

    const durableJob = peekEpicTerminalDurableCreate(
      terminal.hostId,
      terminal.id,
    );
    expect(durableJob).not.toBeNull();
    expect(durableJob?.request).toEqual({
      hostId: terminal.hostId,
      terminalId: terminal.id,
      epicId: "epic-1",
      cwd: "/Users/tgill",
      cols: EPIC_TERMINAL_DURABLE_CREATE_DEFAULT_COLS,
      rows: EPIC_TERMINAL_DURABLE_CREATE_DEFAULT_ROWS,
    });
  });
});
