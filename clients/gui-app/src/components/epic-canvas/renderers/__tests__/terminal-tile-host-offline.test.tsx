import { DesktopListings } from "../../../../../../desktop/src/renderer-shell/desktop-listings";
import {
  readDesktopDirectory,
  registeredHostList,
} from "../../../../../../desktop/src/electron-main/host/registered-host-list";
import {
  startTestDirectory,
  startColdDirectory,
} from "@/lib/host/test-support/cold-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { moveComputer } from "../../__tests__/computer-move-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { create } from "zustand";
import type { TerminalSessionExitReason } from "@traycer/protocol/host/terminal/unary-schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { ListedComputerDirectory } from "@/lib/host/test-support/listed-computer-directory";
import {
  listedComputerEntry,
  registeredHost,
  stoppedSandboxEntry,
  stoppingSandboxEntry,
} from "@/lib/host/test-support/listed-computer-entries";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicTerminalRef } from "@/stores/epics/canvas/types";

vi.mock("../../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { info: vi.fn() },
}));
vi.mock("../../../../../../desktop/src/config", () => ({
  config: { environment: "staging" },
}));

vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));

let boundDirectory: HostDirectoryService | null = null;
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => (boundDirectory ? { directory: boundDirectory } : null),
}));

// Exercise real reachability with a listed computer in the directory.

const testState = vi.hoisted(() => ({
  canMutate: true,
  closeMutateAsync: vi.fn(() => Promise.resolve()),
  navigateNested: vi.fn(),
  sandboxEntry: null as HostDirectoryEntry | null,
  closedNotification: vi.fn(),
  listReadFailure: null as Error | null,
  retryListRead: vi.fn(),
  readySessionHostIds: new Set<string>(),
  onSessionLost: vi.fn(),
  handleArgs: [] as Array<{
    readonly enabled: boolean;
    readonly cols: number;
    readonly rows: number;
  }>,
}));

// Change status after mount to exercise onSessionLost.
const recoveryHandle = {
  scope: { kind: "epic" as const, epicId: "epic-1" },
  sessionId: "terminal-1",
  dispose: () => undefined,
  store: create(() => ({
    // Keep status wide enough for post-mount transitions.
    status: "running",
    connectionStatus: "open" as const,
    exitCode: null as number | null,
    exitReason: null as TerminalSessionExitReason | null,
    effectiveCols: 80,
    effectiveRows: 24,
    lastOutputPreview: null,
    writeInput: () => undefined,
    requestResize: () => undefined,
    setWriter: () => undefined,
  })),
};

// Supply sandbox state separately from the task home directory.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => testState.sandboxEntry,
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => testState.navigateNested,
}));

vi.mock(
  "@/stores/notifications/app-local-notifications-store",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/stores/notifications/app-local-notifications-store")
    >()),
    emitTerminalClosedNotification: testState.closedNotification,
  }),
);

// Fall back to the real registry outside the explicitly ready sessions.
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
      >();
    return {
      ...actual,
      hasReadyRemoteSession: (hostId: string) =>
        testState.readySessionHostIds.has(hostId) ||
        actual.hasReadyRemoteSession(hostId),
    };
  },
);

vi.mock("@/hooks/host/use-bounded-host-load", () => ({
  useBoundedHostLoad: () => ({ kind: "ready" as const }),
}));

vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => "epic-1",
}));

vi.mock("@/hooks/terminal/use-terminal-session-recovery", () => ({
  useTerminalSessionRecovery: () => ({
    recoverNonce: 0,
    recoveryExhausted: true,
    onManualReconnect: () => undefined,
    onSessionHealthy: () => undefined,
    onSessionLost: testState.onSessionLost,
  }),
}));

vi.mock("@/hooks/agent/use-terminal-tile-bootstrap", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/agent/use-terminal-tile-bootstrap")
    >();
  return {
    ...actual,
    TerminalXtermHost: () => null,
    useTerminalTileBootstrap: () => ({
      handle: null,
      createIsError: false,
      createError: null,
      retry: () => undefined,
      hostHasSession: false,
      hostSessionExited: false,
    }),
  };
});

vi.mock(
  "@/lib/registries/terminal-session-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/registries/terminal-session-registry")
      >();
    return {
      ...actual,
      useTerminalSessionHandle: (args: {
        readonly enabled: boolean;
        readonly cols: number;
        readonly rows: number;
      }) => {
        testState.handleArgs.push(args);
        return args.enabled ? recoveryHandle : null;
      },
    };
  },
);

vi.mock("@/hooks/terminal/use-epic-terminal-authority", () => ({
  useEpicTerminalAuthority: () => ({
    capability: "capable",
    projection: {
      record: {
        terminalId: "terminal-1",
        hostId: "host-1",
        scope: { kind: "epic", epicId: "epic-1" },
        launch: {
          cwd: "/work/repo",
          shellCommand: "/bin/zsh",
          shellArgs: [],
        },
        manualTitle: "shell",
        revision: 1,
        createdAt: "2026-08-17T10:00:00.000Z",
        updatedAt: "2026-08-17T10:00:00.000Z",
      },
      runtime: {
        status: "running",
        sessionId: "terminal-1",
        currentCwd: "/work/repo",
        activeProcessName: null,
        cols: 80,
        rows: 24,
      },
    },
    viewModel: {
      terminalId: "terminal-1",
      manualTitle: "shell",
      activeProcessName: null,
      launchCwd: "/work/repo",
      liveCwd: "/work/repo",
      runtimeStatus: "running",
      isDormant: false,
      displayTitle: "shell",
    },
    canMutate: testState.canMutate,
    migrationPending: false,
    migrationError: null,
    retryMigration: () => undefined,
    listReadFailure: testState.listReadFailure,
    retryListRead: testState.retryListRead,
    create: { mutateAsync: vi.fn(), isPending: false },
    ensureRunning: { mutateAsync: vi.fn(), isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
    close: { mutateAsync: testState.closeMutateAsync, isPending: false },
  }),
}));

vi.mock("@/hooks/terminal/use-epic-terminal-durable-create", () => ({
  useEpicTerminalDurableCreate: () => null,
}));

vi.mock("@/lib/perf/terminal-load-perf", () => ({
  beginTerminalLoad: vi.fn(),
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    getActiveHostId: () => HOST_ID,
    getRequestContextUserId: () => null,
    onChange: () => () => undefined,
    request: vi.fn(),
  }),
}));

vi.mock("@/lib/analytics", () => ({
  AnalyticsEvent: {
    TerminalOpened: "TerminalOpened",
    TabClosed: "TabClosed",
  },
  Analytics: {
    getInstance: () => ({ track: vi.fn() }),
  },
  analyticsTargetForCanvasTileType: () => null,
}));

vi.mock("../terminal-quote/terminal-quote-overlay", () => ({
  TerminalQuoteOverlay: () => null,
}));

import { __disposeAllXtermHostsForTests } from "../xterm-host-registry";
import { TerminalTile } from "../terminal-tile";

const EPIC_ID = "epic-1";
const HOST_ID = "host-1";

const queryClient = new QueryClient();

function withTabHost(
  node: ReactNode,
  directory: readonly HostDirectoryEntry[],
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <ListedComputerDirectory entries={directory}>
        <TabHostProvider hostId={HOST_ID}>{node}</TabHostProvider>
      </ListedComputerDirectory>
    </QueryClientProvider>
  );
}

function resetNavigationSpy(): void {
  testState.navigateNested.mockReset();
  testState.navigateNested.mockImplementation(
    (
      _epicId: string,
      _tabId: string,
      prepare: () => NestedFocusTarget | null,
    ) => {
      return prepare();
    },
  );
}

function hostTerminalNode(id: string, instanceId: string): EpicTerminalRef {
  return {
    id,
    instanceId,
    type: "terminal",
    name: "shell",
    hostId: HOST_ID,
    authority: "host",
    legacyFallback: {
      name: "shell",
      titleSource: "manual",
      cwd: "/work/repo",
    },
  };
}

function openHostTerminalFixture(): {
  readonly viewTabId: string;
  readonly paneId: string;
  readonly node: EpicTerminalRef;
} {
  const store = useEpicCanvasStore.getState();
  const viewTabId = store.openEpicTab(EPIC_ID, "Epic");
  const node = hostTerminalNode("terminal-1", "inst-terminal-1");
  store.openTileInTab(viewTabId, node);
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("expected view tab canvas");
  const pane = collectPanes(canvas.root)[0];
  return { viewTabId, paneId: pane.id, node };
}

const OFFLINE_LINE =
  'Host "Work Mac" is unreachable, so this terminal is unavailable until that host is back. Closing this tab only removes it from the canvas.';

function renderTile(directory: readonly HostDirectoryEntry[]) {
  const fixture = openHostTerminalFixture();
  const tile = (
    <TerminalTile
      viewTabId={fixture.viewTabId}
      node={fixture.node}
      tileId={fixture.paneId}
      isActive
    />
  );
  const view = render(withTabHost(tile, directory));
  return {
    update: (next: readonly HostDirectoryEntry[]) =>
      view.rerender(withTabHost(tile, next)),
  };
}

describe("<TerminalTile /> bound to a computer the account lists offline", () => {
  beforeEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    testState.canMutate = true;
    testState.closeMutateAsync.mockReset();
    testState.onSessionLost.mockReset();
    testState.closedNotification.mockReset();
    testState.listReadFailure = null;
    testState.retryListRead.mockReset();
    testState.sandboxEntry = null;
    testState.readySessionHostIds.clear();
    testState.handleArgs = [];
    resetNavigationSpy();
  });

  afterEach(() => {
    cleanup();
    __disposeAllXtermHostsForTests();
  });

  it("keeps the terminal wait through both temporary directory returns", () => {
    const previous = useAuthStore.getState().contextMetadata;
    useAuthStore.setState({
      contextMetadata: { userId: "owner-1", username: "Owner" },
    });
    try {
      const online = listedComputerEntry(HOST_ID, "Work Mac", "connectable");
      const offline = listedComputerEntry(HOST_ID, "Work Mac", "offline");
      const { update } = renderTile([online]);
      const finish = moveComputer(HOST_ID, "owner-1", "team");
      const line = screen.getByText("Moving…");
      update([listedComputerEntry("other-host", "Other Mac", "connectable")]);
      expect(screen.getByText("Moving…")).toBe(line);
      expect(testState.closedNotification).not.toHaveBeenCalled();
      for (const row of [offline, online, offline, online]) {
        update([row]);
        expect(screen.getByText("Moving…")).toBe(line);
      }
      finish();
      expect(screen.queryByText("Moving…")).toBeNull();
      expect(testState.closedNotification).not.toHaveBeenCalled();
    } finally {
      useAuthStore.setState({ contextMetadata: previous });
    }
  });

  it("says the computer is unreachable, not that the terminal is closed, and files no notification", () => {
    renderTile([listedComputerEntry(HOST_ID, "Work Mac", "offline")]);

    expect(screen.getByText(OFFLINE_LINE)).toBeTruthy();
    expect(screen.queryByText(/permanently closed/)).toBeNull();
    expect(testState.closedNotification).not.toHaveBeenCalled();
  });

  it("keeps a blocked terminal open when a window starts reading during the first fleet read", async () => {
    const service = "http://localhost:5005";
    const userId = "test-user";
    const signal = new AbortController().signal;
    const native = new DesktopListings(service);
    const options = {
      service,
      login: {
        authority: {
          userId,
          coverage: "coherent" as const,
          signal,
          canAccess: () => true,
        },
        credential: () => ({ bearer: "token", signal }),
      },
      current: () => true,
      check: undefined,
      read: "desktop-window:user-action" as const,
    };
    const other = {
      ...registeredHost,
      owner: { kind: "user" as const, id: userId },
      pqPublicKey: null,
    };
    const blocked = { ...other, hostId: HOST_ID, publicKey: "invalid" };
    const pending = Promise.withResolvers<never>();
    const first = readDesktopDirectory({
      ...options,
      caller: {},
      blocked: [],
      rawIds: new Set(),
      transport: () =>
        Promise.resolve({
          kind: "ok",
          response: { hosts: [other, blocked] },
        }),
      changed: (view) => {
        native.publish({
          identityKey: userId,
          ...structuredClone(registeredHostList(view, [])),
        });
      },
    });
    const direct = readDesktopDirectory({
      ...options,
      caller: {},
      blocked: [],
      rawIds: new Set(),
      transport: () => pending.promise,
      changed: null,
    });
    try {
      const result = await first;
      expect(result.kind).toBe("partial");
      const directory = await startTestDirectory(() => {
        const listing = native.current(userId, "token");
        const view = listing && native.directoryFor(listing.response);
        if (!view) throw new Error("Expected a fleet view");
        return Promise.resolve({ kind: "directory", view, published: false });
      });
      boundDirectory = directory;
      expect(directory.snapshot().map((row) => row.hostId)).toEqual([
        other.hostId,
      ]);
      renderTile(directory.snapshot());
      expect(testState.closedNotification).not.toHaveBeenCalled();
      expect(screen.queryByText(/permanently closed/)).toBeNull();
    } finally {
      pending.reject(new Error("offline"));
      await direct;
      cleanup();
      boundDirectory?.dispose();
      boundDirectory = null;
      clearHostKeyPinStore();
    }
  });

  it("posts nothing on a cold partial listing and closes once on confirmed absence", async () => {
    const { listing, directory } = await startColdDirectory(
      "other-host",
      HOST_ID,
    );
    boundDirectory = directory;
    try {
      expect(directory.snapshot().map((row) => row.hostId)).toEqual([
        "other-host",
      ]);
      expect(directory.completeHostIds()).toBeNull();
      renderTile(directory.snapshot());
      expect(testState.closedNotification).not.toHaveBeenCalled();
      expect(screen.queryByText(/permanently closed/)).toBeNull();
      listing.removeBlocked();
      await act(async () => {
        await directory.refresh();
      });
      expect(screen.getByText(/permanently closed/)).toBeTruthy();
      expect(testState.closedNotification).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      boundDirectory = null;
      directory.dispose();
      clearHostKeyPinStore();
    }
  });

  it("does not close a saved terminal when only a withheld label remains", async () => {
    const { listing, directory } = await startColdDirectory(
      "other-host",
      "blocked",
    );
    boundDirectory = directory;
    try {
      listing.withholdOnlyLabel();
      await directory.refresh();
      expect(directory.snapshot()).toMatchObject([
        { hostId: "other-host", withheld: true },
      ]);
      renderTile(directory.snapshot());
      expect(testState.closedNotification).not.toHaveBeenCalled();
      expect(screen.queryByText(/permanently closed/)).toBeNull();
    } finally {
      cleanup();
      boundDirectory = null;
      directory.dispose();
      clearHostKeyPinStore();
    }
  });

  it("posts once for an omitted computer even when another computer is blocked", async () => {
    const { directory } = await startColdDirectory("other-host", "blocked");
    boundDirectory = directory;
    try {
      renderTile(directory.snapshot());
      expect(testState.closedNotification).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/permanently closed/)).toBeTruthy();
    } finally {
      cleanup();
      boundDirectory = null;
      directory.dispose();
      clearHostKeyPinStore();
    }
  });

  it("keeps 'permanently closed' and the notification for a computer that left the account", () => {
    renderTile([listedComputerEntry("other-host", "Other Mac", "connectable")]);

    expect(
      screen.getByText(
        /is unreachable\. This terminal is permanently closed\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
    expect(testState.closedNotification).toHaveBeenCalledTimes(1);
  });

  it("keeps its own words for a stopped sandbox", () => {
    const stopped = stoppedSandboxEntry(
      listedComputerEntry(HOST_ID, "Work Mac", "offline"),
    );
    testState.sandboxEntry = stopped;
    renderTile([stopped]);

    expect(
      screen.getByText(
        "Work Mac is stopped. Start it to use this terminal again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
  });

  it("renders the live tile, without a remount, when the computer comes back", () => {
    const { update } = renderTile([
      listedComputerEntry(HOST_ID, "Work Mac", "offline"),
    ]);
    expect(screen.getByText(OFFLINE_LINE)).toBeTruthy();
    expect(testState.handleArgs).toHaveLength(0);

    update([listedComputerEntry(HOST_ID, "Work Mac", "connectable")]);

    expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
    expect(testState.handleArgs.length).toBeGreaterThan(0);
    expect(testState.closedNotification).not.toHaveBeenCalled();
  });

  it("says the terminal failed to start, with Retry that asks the list read again, when the list read failed with no collection", () => {
    testState.listReadFailure = new Error(
      "Remote session dropped before the response arrived",
    );
    renderTile([listedComputerEntry(HOST_ID, "Work Mac", "connectable")]);

    expect(
      screen.getByText(
        "Failed to start terminal: Remote session dropped before the response arrived",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Starting terminal session…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(testState.retryListRead).toHaveBeenCalledTimes(1);
  });

  it("renders the live tile and files nothing while the computer is online", () => {
    renderTile([listedComputerEntry(HOST_ID, "Work Mac", "connectable")]);

    expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
    expect(screen.queryByText(/permanently closed/)).toBeNull();
    expect(testState.handleArgs.length).toBeGreaterThan(0);
    expect(testState.closedNotification).not.toHaveBeenCalled();
  });

  describe("whose lease reads it dead offline before its row does", () => {
    const ONLINE_ROW = listedComputerEntry(HOST_ID, "Work Mac", "connectable");

    function mountLeaseOnHost() {
      return mountTestSelectionAuthority({
        hosts: [
          { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
        ],
        readyComputers: [HOST_ID],
      });
    }

    it("says the computer is unreachable, shows no live terminal, and files no notification", () => {
      const authority = mountLeaseOnHost();
      act(() => {
        authority.goCold(HOST_ID);
      });
      renderTile([ONLINE_ROW]);

      expect(screen.getByText(OFFLINE_LINE)).toBeTruthy();
      expect(screen.queryByText(/permanently closed/)).toBeNull();
      expect(testState.handleArgs).toHaveLength(0);
      expect(testState.closedNotification).not.toHaveBeenCalled();
    });

    it("renders the live tile again, and files no notification, when the lease leaves dead", () => {
      const authority = mountLeaseOnHost();
      act(() => {
        authority.goCold(HOST_ID);
      });
      renderTile([ONLINE_ROW]);
      expect(screen.getByText(OFFLINE_LINE)).toBeTruthy();

      act(() => {
        authority.connectComputer(HOST_ID);
      });

      expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
      expect(testState.handleArgs.length).toBeGreaterThan(0);
      expect(testState.closedNotification).not.toHaveBeenCalled();
    });

    it("says a stopping sandbox is stopped and files the stopped notification once", () => {
      const stopping = stoppingSandboxEntry(ONLINE_ROW);
      testState.sandboxEntry = stopping;
      const authority = mountLeaseOnHost();
      act(() => {
        authority.goCold(HOST_ID);
      });
      renderTile([stopping]);

      expect(
        screen.getByText(
          "Work Mac is stopped. Start it to use this terminal again.",
        ),
      ).toBeTruthy();
      expect(testState.handleArgs).toHaveLength(0);
      expect(testState.closedNotification).toHaveBeenCalledTimes(1);
      expect(testState.closedNotification).toHaveBeenCalledWith(
        expect.objectContaining({ sandboxStopped: true }),
      );
    });

    it("renders the live tile while a session to the computer is ready", () => {
      const authority = mountLeaseOnHost();
      act(() => {
        authority.goCold(HOST_ID);
      });
      testState.readySessionHostIds.add(HOST_ID);
      renderTile([ONLINE_ROW]);

      expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
      expect(testState.handleArgs.length).toBeGreaterThan(0);
      expect(testState.closedNotification).not.toHaveBeenCalled();
    });
  });
});
