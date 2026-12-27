import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";
import { useMountedPaneTabs } from "@/components/epic-canvas/canvas/use-mounted-pane-tabs";
import { resolveCanvasDropPreview } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSurface } from "@/components/epic-tabs/epic-surface";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import { TooltipProvider } from "@/components/ui/tooltip";
import { openInSidePane } from "@/lib/bots-in-tasks/open-task-pane";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  ArtifactTileRef,
  EpicCanvasState,
  EpicNodeRef,
  TilePane,
} from "@/stores/epics/canvas/types";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { StripItem } from "@/stores/tabs/layout";

const viewportState = vi.hoisted(() => ({ mobile: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  isMobileViewport: () => viewportState.mobile,
  useIsMobileViewport: () => viewportState.mobile,
}));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: () => false,
  useMatch: () => undefined,
  useNavigate: () => () => Promise.resolve(),
  useRouter: () => undefined,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));

vi.mock("@/providers/epic-session-provider", () => ({
  EpicSessionProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));

vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));

vi.mock(
  "@/components/epic-canvas/renderers/simulator-catalog-provider",
  () => ({
    SimulatorCatalogProvider: (props: { readonly children: ReactNode }) => (
      <>{props.children}</>
    ),
  }),
);

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree", () => ({
  ArtifactFolderActivationBridge: () => null,
}));

vi.mock("@/components/epic-canvas/pip/agent-browser-pip", () => ({
  AgentBrowserPip: () => null,
}));

vi.mock("@/components/task-bots/bot-settings-dialog", () => ({
  BotSettingsDialogMount: () => null,
}));

vi.mock("@/components/epic-canvas/renderers/change-host-dialog-mount", () => ({
  ChangeHostDialogMount: () => null,
}));

vi.mock("@/components/epic-canvas/epic-route-session-body", () => ({
  EpicRouteSessionBody: (props: {
    readonly epicId: string;
    readonly tabId: string;
  }) => (
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <TileCanvas epicId={props.epicId} tabId={props.tabId} />
    </SnapshotLoadingProvider>
  ),
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-column", () => ({
  EpicSidebarColumn: (props: { readonly tabId: string }) => (
    <aside data-testid="epic-sidebar-column" data-tab-id={props.tabId} />
  ),
}));

vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanel: (props: { readonly epicId: string; readonly tabId: string }) => (
    <div data-testid="task-panel-mock" data-tab-id={props.tabId}>
      Task panel for {props.epicId}
    </div>
  ),
  TaskPanelLoading: (props: {
    readonly epicId: string;
    readonly tabId: string;
  }) => (
    <div data-testid="task-panel-loading-mock" data-tab-id={props.tabId}>
      Loading panel for {props.epicId}
    </div>
  ),
}));

vi.mock("@/components/epic-canvas/renderers/epic-node-tile", () => ({
  EpicNodeTile: (props: { readonly node: { readonly name: string } }) => (
    <div data-testid="mock-tile-body">{props.node.name}</div>
  ),
}));

vi.mock("@/components/sandboxes/pending-sandbox-sends", () => ({
  PendingSandboxSendStrip: () => null,
}));

const EPIC_A = "epic-sbs-a";
const EPIC_B = "epic-sbs-b";
const TAB_A = "tab-sbs-a";
const TAB_B = "tab-sbs-b";
const HOST_ID = "host-local";

function specRef(id: string, name: string): ArtifactTileRef {
  return {
    id,
    instanceId: `${id}-inst`,
    type: "spec",
    name,
    hostId: HOST_ID,
  };
}

function chatRef(id: string, name: string): EpicNodeRef {
  return {
    id,
    instanceId: `${id}-inst`,
    type: "chat",
    name,
    hostId: HOST_ID,
  };
}

function twoPaneCanvas(): EpicCanvasState {
  const a = specRef("spec-a", "Spec Alpha");
  const b = specRef("spec-b", "Spec Beta");
  const c = specRef("spec-c", "Spec Gamma");
  const pane1: TilePane = {
    kind: "pane",
    id: "pane-1",
    tabInstanceIds: [a.instanceId, b.instanceId],
    activeTabId: a.instanceId,
    previewTabId: null,
    activationHistory: [a.instanceId, b.instanceId],
  };
  const pane2: TilePane = {
    kind: "pane",
    id: "pane-2",
    tabInstanceIds: [c.instanceId],
    activeTabId: c.instanceId,
    previewTabId: null,
    activationHistory: [c.instanceId],
  };
  return {
    root: {
      kind: "group",
      id: "group-root",
      direction: "horizontal",
      children: [pane1, pane2],
    },
    sizesByGroupId: { "group-root": [0.4, 0.6] },
    activePaneId: "pane-1",
    tilesByInstanceId: {
      [a.instanceId]: a,
      [b.instanceId]: b,
      [c.instanceId]: c,
    },
  };
}

function singlePaneCanvas(prefix: string): EpicCanvasState {
  const a = specRef(`${prefix}-spec`, "Spec Solo");
  return {
    root: {
      kind: "pane",
      id: `${prefix}-pane-solo`,
      tabInstanceIds: [a.instanceId],
      activeTabId: a.instanceId,
      previewTabId: null,
      activationHistory: [a.instanceId],
    },
    sizesByGroupId: {},
    activePaneId: `${prefix}-pane-solo`,
    tilesByInstanceId: {
      [a.instanceId]: a,
    },
  };
}

function setStripItems(items: ReadonlyArray<StripItem>, activeItemId: string) {
  useTabsStore.setState({
    items,
    activeItemId,
  });
}

function groupInSideBySide(): void {
  setStripItems(
    [
      {
        kind: "split",
        id: "split-1",
        left: { kind: "tab", ref: { kind: "epic", id: TAB_A } },
        right: { kind: "tab", ref: { kind: "epic", id: TAB_B } },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    ],
    "split-1",
  );
}

function ungroupTabs(): void {
  setStripItems(
    [
      {
        kind: "tab",
        id: `tab:epic:${TAB_A}`,
        ref: { kind: "epic", id: TAB_A },
      },
      {
        kind: "tab",
        id: `tab:epic:${TAB_B}`,
        ref: { kind: "epic", id: TAB_B },
      },
    ],
    `tab:epic:${TAB_A}`,
  );
}

function renderSurface(tabId: string, epicId: string): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <EpicSurface epicId={epicId} tabId={tabId} />
        </TabSurfaceActivityProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function makeKeybindingRouter(epicId: string, tabId: string): KeybindingRouter {
  return {
    getPathname: () => `/epics/${epicId}/${tabId}`,
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicList: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToTabIntent: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
    goBack: () => undefined,
    goForward: () => undefined,
  };
}

describe("Side-by-side task mode", () => {
  beforeEach(() => {
    viewportState.mobile = false;
    useMobileTaskPanelStore.setState({ openTabId: null, openedFrom: null });
    useLayoutStore.setState(DEFAULT_LAYOUT_SNAPSHOT);
    useEpicCanvasStore.setState({
      tabsById: {
        [TAB_A]: { tabId: TAB_A, epicId: EPIC_A, name: "Task A" },
        [TAB_B]: { tabId: TAB_B, epicId: EPIC_B, name: "Task B" },
      },
      openTabOrder: [TAB_A, TAB_B],
      activeTabId: TAB_A,
      canvasByTabId: {
        [TAB_A]: twoPaneCanvas(),
        [TAB_B]: singlePaneCanvas("b"),
      },
    });
    ungroupTabs();
  });

  afterEach(() => {
    cleanup();
    useMobileTaskPanelStore.setState({ openTabId: null, openedFrom: null });
  });

  it("merges all tabs into one pane when grouped side-by-side and restores the original split layout when ungrouped", () => {
    renderSurface(TAB_A, EPIC_A);

    // Ungrouped: two split panes + inline sidebar column + split buttons.
    expect(screen.getAllByTestId("tab-group")).toHaveLength(2);
    expect(screen.getByTestId("epic-sidebar-column")).toBeTruthy();
    expect(screen.getAllByTestId("tab-strip-split")).toHaveLength(2);
    expect(screen.queryByTestId("tab-strip-task-panel")).toBeNull();

    // Group into side-by-side view.
    act(() => {
      groupInSideBySide();
    });

    // Single merged pane with all 3 tabs, no inline sidebar, no split/close-group buttons.
    const mergedGroups = screen.getAllByTestId("tab-group");
    expect(mergedGroups).toHaveLength(1);
    expect(mergedGroups[0].dataset.mergedPane).toBe("true");
    expect(screen.queryByTestId("epic-sidebar-column")).toBeNull();
    expect(screen.queryByTestId("tab-strip-split")).toBeNull();
    expect(screen.queryByTestId("tab-strip-close-group")).toBeNull();
    expect(screen.getByTestId("tab-strip-task-panel")).toBeTruthy();

    // All tabs from both underlying panes appear in the merged strip, and only
    // the active pane's active tab is selected.
    const stripTabs = screen.getAllByRole("tab");
    expect(stripTabs.map((el) => el.dataset.tabId)).toEqual([
      "spec-a-inst",
      "spec-b-inst",
      "spec-c-inst",
    ]);
    expect(stripTabs[0].getAttribute("aria-selected")).toBe("true");
    expect(stripTabs[1].getAttribute("aria-selected")).toBe("false");
    expect(stripTabs[2].getAttribute("aria-selected")).toBe("false");

    // Clicking a tab from pane-2 selects it without destroying the underlying split tree.
    fireEvent.click(stripTabs[2]);
    expect(screen.getAllByRole("tab")[2].getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getAllByRole("tab")[0].getAttribute("aria-selected")).toBe(
      "false",
    );
    const canvasWhileGrouped =
      useEpicCanvasStore.getState().canvasByTabId[TAB_A];
    expect(canvasWhileGrouped?.root?.kind).toBe("group");
    expect(canvasWhileGrouped?.sizesByGroupId["group-root"]).toEqual([
      0.4, 0.6,
    ]);
    expect(canvasWhileGrouped?.activePaneId).toBe("pane-2");

    // Ungroup: original 2-pane split layout and inline sidebar return intact.
    act(() => {
      ungroupTabs();
    });
    expect(screen.getAllByTestId("tab-group")).toHaveLength(2);
    expect(screen.getByTestId("epic-sidebar-column")).toBeTruthy();
    expect(screen.getAllByTestId("tab-strip-split")).toHaveLength(2);
    expect(screen.queryByTestId("tab-strip-task-panel")).toBeNull();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.sizesByGroupId[
        "group-root"
      ],
    ).toEqual([0.4, 0.6]);
  });

  it("opens the task panel as a modal drawer in front of the task pane and closes on ungroup", () => {
    groupInSideBySide();
    renderSurface(TAB_A, EPIC_A);

    const surface = document.querySelector(`[data-epic-surface="${TAB_A}"]`);
    if (!(surface instanceof HTMLElement)) {
      throw new Error("expected task surface element");
    }

    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();

    // Open via the tab-strip task panel button.
    fireEvent.click(screen.getByTestId("tab-strip-task-panel"));

    const drawer = within(surface).getByTestId("mobile-task-panel-drawer");
    expect(drawer.dataset.side).toBe("right");
    expect(within(drawer).getByTestId("task-panel-loading-mock")).toBeTruthy();

    // Respects sidebarSide preference when configured to the left edge.
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: {
          ...state.arrangement,
          sidebarSide: "left",
        },
      }));
    });
    expect(
      within(surface).getByTestId("mobile-task-panel-drawer").dataset.side,
    ).toBe("left");

    // Ungrouping closes the modal drawer and restores the desktop sidebar column.
    act(() => {
      ungroupTabs();
    });
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
    expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
    expect(screen.getByTestId("epic-sidebar-column")).toBeTruthy();
  });

  it("omits split items from the merged tab context menu and closes tabs across panes", () => {
    groupInSideBySide();
    renderSurface(TAB_A, EPIC_A);

    const stripTabs = screen.getAllByRole("tab");
    fireEvent.contextMenu(stripTabs[0]);

    expect(screen.queryByText("Split Up")).toBeNull();
    expect(screen.queryByText("Split Down")).toBeNull();
    expect(screen.queryByText("Split Left")).toBeNull();
    expect(screen.queryByText("Split Right")).toBeNull();

    // Close Others removes tabs from both pane-1 and pane-2, leaving only spec-a.
    fireEvent.click(screen.getByText("Close Others"));
    expect(screen.getAllByRole("tab").map((el) => el.dataset.tabId)).toEqual([
      "spec-a-inst",
    ]);
  });

  it("opens the modal drawer via showTaskPanel and app.sidebar.toggle shortcut in side-by-side mode", () => {
    groupInSideBySide();
    renderSurface(TAB_A, EPIC_A);

    act(() => {
      showTaskPanel(EPIC_A, "bots", null);
    });
    expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_A);
    expect(screen.getByTestId("mobile-task-panel-drawer")).toBeTruthy();

    // Toggling via app.sidebar.toggle closes it, then opens it again.
    const router = makeKeybindingRouter(EPIC_A, TAB_A);
    act(() => {
      dispatchAction("app.sidebar.toggle", router);
    });
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();

    act(() => {
      dispatchAction("app.sidebar.toggle", router);
    });
    expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_A);
  });

  it("blocks splits from tile opens, openInSidePane, DnD body drops, and split shortcuts while side-by-side", () => {
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [TAB_A]: singlePaneCanvas("a"),
        [TAB_B]: singlePaneCanvas("b"),
      },
    });
    useSettingsStore.setState((state) => ({
      tilePlacement: {
        ...state.tilePlacement,
        artifacts: "split",
      },
    }));
    groupInSideBySide();

    // 1. openTileWithNavigation with split setting opens in the single pane without splitting.
    openTileWithNavigation(
      {
        node: specRef("spec-d", "Spec Delta"),
        target: { tabId: TAB_A },
        gesture: "explicit",
        modifiers: { shift: true, alt: false, middle: false },
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
    expect(
      collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.root ?? null,
      ),
    ).toHaveLength(1);

    // 2. openInSidePane does not create a new split pane when none exists yet.
    openInSidePane(EPIC_A, { node: specRef("spec-e", "Spec Epsilon") });
    expect(
      collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.root ?? null,
      ),
    ).toHaveLength(1);

    // 3. Body drop near right edge resolves to "center" instead of "right" split.
    const preview = resolveCanvasDropPreview({
      source: {
        kind: "artifact-tab",
        epicId: EPIC_A,
        viewTabId: TAB_A,
        sourceGroupId: "a-pane-solo",
        tabId: "a-spec-inst",
        isPreview: false,
      },
      target: {
        kind: "artifact-tab-group-body",
        viewTabId: TAB_A,
        groupId: "a-pane-solo",
        tabCount: 3,
      },
      activeRect: null,
      targetRect: { left: 0, top: 0, width: 400, height: 400 },
      targetElement: null,
      point: { x: 390, y: 200 },
    });
    expect(preview).toEqual({
      kind: "artifact-tab-group-body",
      groupId: "a-pane-solo",
      position: "center",
    });

    // 4. Split keybindings are disabled in side-by-side mode.
    const router = makeKeybindingRouter(EPIC_A, TAB_A);
    expect(dispatchAction("group.split.horizontal", router)).toBe(false);
    expect(dispatchAction("group.split.vertical", router)).toBe(false);
    expect(dispatchAction("group.split-right", router)).toBe(false);
    expect(
      collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.root ?? null,
      ),
    ).toHaveLength(1);
  });

  it("navigates across all merged tabs with tab.next and tab.prev in side-by-side mode", () => {
    groupInSideBySide();
    const router = makeKeybindingRouter(EPIC_A, TAB_A);

    // Starts at spec-a (pane-1). Next -> spec-b (pane-1). Next -> spec-c (pane-2).
    expect(dispatchAction("tab.next", router)).toBe(true);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.activePaneId,
    ).toBe("pane-1");

    expect(dispatchAction("tab.next", router)).toBe(true);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.activePaneId,
    ).toBe("pane-2");

    // Prev goes back to spec-b (pane-1).
    expect(dispatchAction("tab.prev", router)).toBe(true);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[TAB_A]?.activePaneId,
    ).toBe("pane-1");
  });

  it("retains chats from every underlying pane in useMountedPaneTabs so hosted chat records stay slotted", () => {
    const c1 = chatRef("chat-1", "Bot 1");
    const c2 = chatRef("chat-2", "Bot 2");
    const pane1: TilePane = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [c1.instanceId],
      activeTabId: c1.instanceId,
      previewTabId: null,
      activationHistory: [c1.instanceId],
    };
    const pane2: TilePane = {
      kind: "pane",
      id: "pane-2",
      tabInstanceIds: [c2.instanceId],
      activeTabId: c2.instanceId,
      previewTabId: null,
      activationHistory: [c2.instanceId],
    };

    const { result } = renderHook(() =>
      useMountedPaneTabs({
        activeTabId: c1.instanceId,
        pane: pane1,
        retainedPanes: [pane1, pane2],
        tabs: [c1, c2],
        paneVisible: true,
      }),
    );

    expect(result.current.has(c1.instanceId)).toBe(true);
    expect(result.current.has(c2.instanceId)).toBe(true);
  });
});
