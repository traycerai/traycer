import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { create } from "zustand";
import type { TerminalSessionExitReason } from "@traycer/protocol/host/terminal/unary-schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicTerminalRef } from "@/stores/epics/canvas/types";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";

const testState = vi.hoisted(() => ({
  reachability: {
    status: "reachable",
    hostLabel: "Host A",
    basis: "directory",
    unavailability: null as string | null,
  },
  navigateResults: [] as Array<NestedFocusTarget | null>,
  navigateNested: vi.fn(),
  // Attachment is independent of the host's ~60s post-exit listing.
  // A tile can attach before exit or open during that grace period.
  bootstrap: {
    attached: true,
    hostSessionExited: false,
  },
}));

// No task folder or stopped sandbox is involved in these cases.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));

const exitedHandle = {
  scope: { kind: "epic" as const, epicId: "epic-test" },
  sessionId: "terminal-1",
  dispose: () => undefined,
  store: create(() => ({
    status: "exited" as const,
    connectionStatus: "open" as const,
    exitCode: 0,
    exitReason: null as TerminalSessionExitReason | null,
    effectiveCols: 80,
    effectiveRows: 24,
    lastOutputPreview: null,
    writeInput: () => undefined,
    requestResize: () => undefined,
    setWriter: () => undefined,
  })),
};

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => testState.navigateNested,
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => testState.reachability,
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => "epic-1",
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

vi.mock("@/hooks/agent/use-terminal-tile-bootstrap", () => ({
  TerminalXtermHost: () => null,
  useTerminalTileBootstrap: () => ({
    handle: testState.bootstrap.attached ? exitedHandle : null,
    createIsError: false,
    createError: null,
    retry: () => undefined,
    hostHasSession: false,
    hostSessionExited: testState.bootstrap.hostSessionExited,
  }),
}));

vi.mock("@/hooks/terminal/use-epic-terminal-authority", () => ({
  useEpicTerminalAuthority: () => ({
    capability: "legacy",
    projection: undefined,
    viewModel: null,
    canMutate: false,
    migrationPending: false,
    migrationError: null,
    retryMigration: () => undefined,
    create: {},
    ensureRunning: {},
    rename: {},
    close: {},
  }),
}));

vi.mock("@/lib/perf/terminal-load-perf", () => ({
  beginTerminalLoad: vi.fn(),
}));

// Stub host identity and readiness for terminal.list and the sign-in
// restart mutation. Neither needs a live host here.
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

import { TerminalTile } from "../terminal-tile";

const EPIC_ID = "epic-1";
const HOST_ID = "host-1";

function withTabHost(node: ReactNode): ReactNode {
  // The sign-in restart mutation requires a QueryClient.
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TabHostProvider hostId={HOST_ID}>{node}</TabHostProvider>
    </QueryClientProvider>
  );
}

function resetNavigationSpy(): void {
  testState.navigateResults = [];
  testState.navigateNested.mockReset();
  testState.navigateNested.mockImplementation(
    (
      _epicId: string,
      _tabId: string,
      prepare: () => NestedFocusTarget | null,
    ) => {
      const target = prepare();
      testState.navigateResults.push(target);
      return target;
    },
  );
}

function terminalNode(id: string, instanceId: string): EpicTerminalRef {
  return {
    id,
    instanceId,
    type: "terminal",
    name: "shell",
    titleSource: "manual",
    hostId: HOST_ID,
    cwd: "/work/repo",
  };
}

function signInTerminalNode(id: string, instanceId: string): EpicTerminalRef {
  return {
    id,
    instanceId,
    type: "terminal",
    name: "Copilot sign-in",
    titleSource: "manual",
    hostId: HOST_ID,
    cwd: "~",
    origin: "provider-login",
    originProviderId: "copilot",
  };
}

function openTerminalFixture(inactiveClose: boolean): {
  readonly viewTabId: string;
  readonly paneId: string;
  readonly closingNode: EpicTerminalRef;
  readonly activeNode: EpicTerminalRef;
} {
  const store = useEpicCanvasStore.getState();
  const viewTabId = store.openEpicTab(EPIC_ID, "Epic");
  const closingNode = terminalNode("terminal-1", "inst-terminal-1");
  store.openTileInTab(viewTabId, closingNode);
  const activeNode = inactiveClose
    ? terminalNode("terminal-2", "inst-terminal-2")
    : closingNode;
  if (inactiveClose) store.openTileInTab(viewTabId, activeNode);
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("expected view tab canvas");
  const pane = collectPanes(canvas.root)[0];
  return { viewTabId, paneId: pane.id, closingNode, activeNode };
}

function expectTileClosed(viewTabId: string, closedInstanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("expected view tab canvas");
  expect(canvas.tilesByInstanceId[closedInstanceId]).toBeUndefined();
}

describe("<TerminalTile /> close navigation", () => {
  beforeEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetAppLocalNotificationsStoreForTests();
    exitedHandle.store.setState({ exitCode: 0, exitReason: null });
    testState.reachability = {
      status: "reachable",
      hostLabel: "Host A",
      basis: "directory",
      unavailability: null,
    };
    testState.bootstrap = { attached: true, hostSessionExited: false };
    resetNavigationSpy();
  });

  afterEach(() => {
    cleanup();
  });

  it("routes unreachable-banner close for an active tile through the nested-focus boundary", () => {
    testState.reachability = {
      status: "unreachable",
      hostLabel: "Host A",
      basis: "directory",
      unavailability: null,
    };
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Close tab" }));

    // A direct close would bypass nested focus while still closing the tab.
    expect(testState.navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      fixture.viewTabId,
      expect.any(Function),
      "user",
    );
    expect(testState.navigateResults[0]).not.toBeNull();
    expect(testState.navigateResults[0]?.tileInstanceId).toBeUndefined();
    expectTileClosed(fixture.viewTabId, fixture.closingNode.instanceId);
  });

  it("routes PTY-exit close for an active tile through the nested-focus boundary", async () => {
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    await waitFor(() => {
      expect(testState.navigateNested).toHaveBeenCalledWith(
        EPIC_ID,
        fixture.viewTabId,
        expect.any(Function),
        "automatic",
      );
    });
    expect(testState.navigateResults[0]).not.toBeNull();
    expect(testState.navigateResults[0]?.tileInstanceId).toBeUndefined();
    expectTileClosed(fixture.viewTabId, fixture.closingNode.instanceId);
  });

  it("keeps an abnormal exit mounted and emits its terminal failure", async () => {
    exitedHandle.store.setState({
      exitCode: 1,
      exitReason: "process-exit",
    });
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    await waitFor(() => {
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
    });
    const notificationId =
      useAppLocalNotificationsStore.getState().orderedIds[0];
    expect(
      useAppLocalNotificationsStore.getState().byId[notificationId].kind,
    ).toBe("terminal.crashed");
    expectTileOpen(fixture.viewTabId, fixture.closingNode.instanceId);
    expect(testState.navigateNested).not.toHaveBeenCalled();
  });

  it("closes a tile that opens onto an already-exited session instead of hanging on startup", async () => {
    // No handle arrives during the grace period. Leaving the tile open
    // could silently spawn a new shell when the period ends.
    testState.bootstrap = { attached: false, hostSessionExited: true };
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    await waitFor(() => {
      expectTileClosed(fixture.viewTabId, fixture.closingNode.instanceId);
    });
    expect(testState.navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      fixture.viewTabId,
      expect.any(Function),
      "automatic",
    );
  });

  it("keeps a crashed tile mounted even while the host still lists its exited session", async () => {
    // Once attached, keep a streamed crash visible for its failure
    // indicator even during the host's post-exit grace period.
    testState.bootstrap = { attached: true, hostSessionExited: true };
    exitedHandle.store.setState({ exitCode: 1, exitReason: "process-exit" });
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    await waitFor(() => {
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
    });
    expectTileOpen(fixture.viewTabId, fixture.closingNode.instanceId);
    expect(testState.navigateNested).not.toHaveBeenCalled();
  });

  it("closes an inactive exited tile without producing a route-write target", async () => {
    const fixture = openTerminalFixture(true);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive={false}
        />,
      ),
    );

    await waitFor(() => {
      expect(testState.navigateNested).toHaveBeenCalled();
    });
    expect(testState.navigateResults[0]).toBeNull();
    expectTileClosed(fixture.viewTabId, fixture.closingNode.instanceId);

    const canvas =
      useEpicCanvasStore.getState().canvasByTabId[fixture.viewTabId];
    if (canvas === undefined) throw new Error("expected view tab canvas");
    const pane = collectPanes(canvas.root)[0];
    expect(pane.activeTabId).toBe(fixture.activeNode.instanceId);
  });

  // A clean exit must leave sign-in output and its only restart control
  // available.
  it("keeps a sign-in terminal tile open after a clean exit, unlike an ordinary terminal", async () => {
    const store = useEpicCanvasStore.getState();
    const viewTabId = store.openEpicTab(EPIC_ID, "Epic");
    const signInNode = signInTerminalNode("term-signin", "inst-term-signin");
    store.openTileInTab(viewTabId, signInNode);
    const canvasBefore = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    if (canvasBefore === undefined) throw new Error("expected view tab canvas");
    const paneId = collectPanes(canvasBefore.root)[0].id;

    render(
      withTabHost(
        <TerminalTile
          viewTabId={viewTabId}
          node={signInNode}
          tileId={paneId}
          isActive
        />,
      ),
    );

    // Give the exit effect two microtasks to close the tile before checking.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expectTileOpen(viewTabId, signInNode.instanceId);
    expect(testState.navigateNested).not.toHaveBeenCalled();

    // The attached tile needs the stream to show the restart panel.
    // In the app, terminal.list has a 60s stale time and does not poll.
    await screen.findByText("Sign-in terminal ended.");
    screen.getByRole("button", { name: /Start again/ });
  });

  it("offers an enabled Start again when a sign-in terminal ends", async () => {
    const store = useEpicCanvasStore.getState();
    const viewTabId = store.openEpicTab(EPIC_ID, "Epic");
    const signInNode = signInTerminalNode("term-signin", "inst-term-signin");
    store.openTileInTab(viewTabId, signInNode);
    const canvasBefore = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    if (canvasBefore === undefined) throw new Error("expected view tab canvas");
    const paneId = collectPanes(canvasBefore.root)[0].id;

    render(
      withTabHost(
        <TerminalTile
          viewTabId={viewTabId}
          node={signInNode}
          tileId={paneId}
          isActive
        />,
      ),
    );

    await screen.findByText("Sign-in terminal ended.");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: /Start again/ })
        .disabled,
    ).toBe(false);
  });

  it("dismisses a capable-host sign-in ended panel through the legacy close branch", async () => {
    const store = useEpicCanvasStore.getState();
    const viewTabId = store.openEpicTab(EPIC_ID, "Epic");
    const signInNode = signInTerminalNode("term-signin", "inst-term-signin");
    store.openTileInTab(viewTabId, signInNode);
    const canvasBefore = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    if (canvasBefore === undefined) throw new Error("expected view tab canvas");
    const paneId = collectPanes(canvasBefore.root)[0].id;

    render(
      withTabHost(
        <TerminalTile
          viewTabId={viewTabId}
          node={signInNode}
          tileId={paneId}
          isActive
        />,
      ),
    );

    await screen.findByText("Sign-in terminal ended.");

    store.closeCanvasTab(viewTabId, paneId, signInNode.instanceId);
    expectTileClosed(viewTabId, signInNode.instanceId);
  });
});

// A directory verdict can justify a persisted closure notification.
// A startup timeout cannot. Both show the banner, so check the feed.
describe("<TerminalTile /> basis notification gate", () => {
  beforeEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetAppLocalNotificationsStoreForTests();
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    exitedHandle.store.setState({ exitCode: 0, exitReason: null });
    testState.bootstrap = { attached: true, hostSessionExited: false };
    resetNavigationSpy();
  });

  afterEach(() => {
    cleanup();
  });

  it('fires "Terminal closed" when unreachable arrives with basis "directory"', async () => {
    testState.reachability = {
      status: "unreachable",
      hostLabel: "Host A",
      basis: "directory",
      unavailability: null,
    };
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    await waitFor(() => {
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
    });
    const notificationId =
      useAppLocalNotificationsStore.getState().orderedIds[0];
    expect(
      useAppLocalNotificationsStore.getState().byId[notificationId].kind,
    ).toBe("terminal.closed");
  });

  it('withholds the notification when unreachable arrives with basis "starting-deadline", while the dead banner still renders', async () => {
    testState.reachability = {
      status: "unreachable",
      hostLabel: "Host A",
      basis: "starting-deadline",
      unavailability: null,
    };
    const fixture = openTerminalFixture(false);

    render(
      withTabHost(
        <TerminalTile
          viewTabId={fixture.viewTabId}
          node={fixture.closingNode}
          tileId={fixture.paneId}
          isActive
        />,
      ),
    );

    // Confirm the banner rendered before checking for an empty feed.
    await screen.findByRole("button", { name: "Close tab" });

    // Allow two microtasks for the notification effect before checking.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(0);
  });
});

// Require text naming the wait. Even an empty mount can lack a spinner.
describe("<TerminalTile /> S5 bounded pre-bootstrap wait", () => {
  beforeEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    resetNavigationSpy();
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    ["checking", "the host"],
    ["host-starting", "Host A"],
  ] as const)(
    "names the host it is waiting on for reachability %s",
    (status, expectedNaming) => {
      testState.reachability = {
        status,
        hostLabel: "Host A",
        basis: "directory",
        unavailability: null,
      };
      const fixture = openTerminalFixture(false);

      render(
        withTabHost(
          <TerminalTile
            viewTabId={fixture.viewTabId}
            node={fixture.closingNode}
            tileId={fixture.paneId}
            isActive
          />,
        ),
      );

      const load = screen.getByTestId(`terminal-tile-${fixture.paneId}`);
      expect(load.textContent).toContain(expectedNaming);
      expect(screen.queryByText("Starting terminal session…")).toBeNull();
    },
  );
});

function expectTileOpen(viewTabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("expected view tab canvas");
  expect(canvas.tilesByInstanceId[instanceId]).toBeDefined();
}
