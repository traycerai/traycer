import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import { pointerEvent } from "@/components/epic-canvas/canvas/__tests__/test-pointer-events";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import {
  DEFAULT_SIDEBAR_WIDTH_PX,
  MAX_SIDEBAR_WIDTH_PX,
  MIN_SIDEBAR_WIDTH_PX,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  silentLaneFactories,
  type LanePermissionRole,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  labelledOrganization,
  ownTaskLabel,
} from "@/__tests__/organization-label-fixtures";
import { OrganizationContext } from "@/hooks/organization/organization-context";
import { tabAutoTint } from "@/components/layout/tabs/tab-identity";
import { useSidebarRailWidthStore } from "@/stores/epics/sidebar-rail-width-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const sidebarRenderCounts = vi.hoisted(() => ({
  liveHost: 0,
  loadingHost: 0,
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar", () => ({
  EpicLeftPanelHost: (props: { epicId: string; tabId: string }) => {
    sidebarRenderCounts.liveHost += 1;
    return (
      <div
        data-testid="epic-sidebar-host-stub"
        data-epic-id={props.epicId}
        data-tab-id={props.tabId}
      />
    );
  },
  EpicLeftPanelLoadingHost: (props: { epicId: string; tabId: string }) => {
    sidebarRenderCounts.loadingHost += 1;
    return (
      <div
        data-testid="epic-sidebar-loading-stub"
        data-epic-id={props.epicId}
        data-tab-id={props.tabId}
      />
    );
  },
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-rail", () => ({
  EpicLeftPanelRail: (props: { orientation: string }) => (
    <div
      data-testid="epic-rail-live-stub"
      data-orientation={props.orientation}
    />
  ),
  EpicLeftPanelStaticRail: (props: { orientation: string }) => (
    <div
      data-testid="epic-rail-static-stub"
      data-orientation={props.orientation}
    />
  ),
}));

// The scope's own behaviour has a suite of its own; here it passes its
// children through, and the upkeep menu is a marker the header must draw
// once the session is ready.
vi.mock("@/components/task-bots/task-panel/task-rail-scope", () => ({
  TaskRailScope: (props: { children: ReactNode }) => <>{props.children}</>,
}));

vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskCollapsedActionButtons: () => null,
  TaskPanelDialogScope: (props: { children: ReactNode }) => (
    <>{props.children}</>
  ),
  OpeningTaskMore: () => <div data-testid="opening-more-stub" />,
  TaskPanelMoreMenu: () => <div data-testid="task-panel-more-menu-stub" />,
}));

// The snapshot scope reads session-bound selectors; stub them so the live
// branch renders against the fake handle without a full projector store.
// Everything else (incl. `useRegisteredEpicTitle` /
// `useRegisteredEpicTitleGenerating`, which the panel task header reads) stays
// real: both fall back safely to `null`/`false` for an epic id with no
// registered handle, which is every case in this file.
vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicSnapshotLoaded: () => true,
    useEpicSnapshotFetchError: () => null,
  };
});

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const EPIC_ID = "sidebar-column-epic";
const TAB_ID = "sidebar-column-tab";

const KEYBINDING_ROUTER: KeybindingRouter = {
  getPathname: () => `/epics/${EPIC_ID}/${TAB_ID}`,
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

// A REAL per-Epic store handle on silent lanes: the column only checks handle
// presence and the session-bound selectors are mocked above, so no snapshot
// ever needs to arrive.
function buildSessionHandle(epicId: string): OpenedStoreForTest {
  return openStoreForTest({
    epicId: epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
}

function buildEditableTitleSession(
  writes: EpicWriteCommandIntent[],
  permissionRole: LanePermissionRole,
): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Header Task",
        permissionRole,
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: lanes.factories,
    writeCommand: (_commandId, intent) => {
      writes.push(intent);
      return Promise.resolve({ hostId: "test-host" });
    },
  });
  lanes.serve(laneTask({ title: "Header Task", permissionRole }));
  __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => handle);
  return handle;
}

/** The app root's query client; the panel header's rename reads it. */
function QueryWrapper(props: { readonly children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <OrganizationContext value={organization.context}>
        {props.children}
      </OrganizationContext>
    </QueryClientProvider>
  );
}

function renderColumn() {
  return render(
    <TooltipProvider>
      <div className="flex">
        <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
      </div>
    </TooltipProvider>,
    { wrapper: QueryWrapper },
  );
}

function renderColumnWithSession(handle: OpenedStoreForTest) {
  return render(
    <TooltipProvider>
      <EpicSessionContext.Provider value={handle}>
        <div className="flex">
          <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
        </div>
      </EpicSessionContext.Provider>
    </TooltipProvider>,
    { wrapper: QueryWrapper },
  );
}

let organization = labelledOrganization();

describe("<EpicSidebarColumn />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    sidebarRenderCounts.liveHost = 0;
    sidebarRenderCounts.loadingHost = 0;
    useLeftPanelStore.setState({
      mainCollapsedByTabId: {},
      sidebarWidthPx: DEFAULT_SIDEBAR_WIDTH_PX,
    });
    useSidebarRailWidthStore.setState({ naturalWidthPxByTabId: {} });
    useSideTabStripStore.setState(useSideTabStripStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    useSelectionAuthorityStore.getState().reset();
  });

  it("renders the loading host and static rail while no session is registered", () => {
    renderColumn();

    const column = screen.getByTestId("epic-sidebar-column");
    expect(column.dataset.sessionReady).toBe("false");
    expect(column.dataset.collapsed).toBe("false");
    expect(screen.getByTestId("epic-sidebar-loading-stub").dataset.epicId).toBe(
      EPIC_ID,
    );
    expect(
      screen.getByTestId("epic-rail-static-stub").dataset.orientation,
    ).toBe("horizontal");
    expect(screen.queryByTestId("epic-sidebar-host-stub")).toBeNull();
  });

  it("uses the live host from its enclosing pane session provider", () => {
    renderColumnWithSession(buildSessionHandle(EPIC_ID));

    const column = screen.getByTestId("epic-sidebar-column");
    expect(column.dataset.sessionReady).toBe("true");
    const host = screen.getByTestId("epic-sidebar-host-stub");
    expect(host.dataset.epicId).toBe(EPIC_ID);
    expect(host.dataset.tabId).toBe(TAB_ID);
    expect(screen.getByTestId("epic-rail-live-stub").dataset.orientation).toBe(
      "horizontal",
    );
    expect(screen.queryByTestId("epic-sidebar-loading-stub")).toBeNull();
  });

  it("does not rerender its subtree when its parent rerenders with the same surface identity", () => {
    const view = renderColumn();
    expect(sidebarRenderCounts.loadingHost).toBe(1);

    view.rerender(
      <TooltipProvider>
        <div className="flex">
          <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
        </div>
      </TooltipProvider>,
    );

    expect(sidebarRenderCounts.loadingHost).toBe(1);
  });

  it("still rerenders for sidebar-owned store updates", () => {
    renderColumn();
    expect(sidebarRenderCounts.loadingHost).toBe(1);

    act(() => {
      useLeftPanelStore.getState().setSidebarWidthPx(480);
    });

    expect(screen.getByTestId("epic-sidebar-column").style.width).toBe("480px");
    expect(sidebarRenderCounts.loadingHost).toBe(2);
  });

  it("still rerenders when its enclosing session context becomes ready", () => {
    const handle = buildSessionHandle(EPIC_ID);
    const view = render(
      <TooltipProvider>
        <EpicSessionContext.Provider value={null}>
          <div className="flex">
            <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
          </div>
        </EpicSessionContext.Provider>
      </TooltipProvider>,
    );
    expect(sidebarRenderCounts.loadingHost).toBe(1);
    expect(screen.getByTestId("epic-sidebar-column").dataset.sessionReady).toBe(
      "false",
    );

    view.rerender(
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <div className="flex">
            <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
          </div>
        </EpicSessionContext.Provider>
      </TooltipProvider>,
    );

    expect(screen.getByTestId("epic-sidebar-column").dataset.sessionReady).toBe(
      "true",
    );
    expect(sidebarRenderCounts.liveHost).toBe(1);
  });

  it("collapses via CSS only: the panel column stays mounted and the rail goes vertical", () => {
    renderColumnWithSession(buildSessionHandle(EPIC_ID));

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });

    const column = screen.getByTestId("epic-sidebar-column");
    expect(column.dataset.collapsed).toBe("true");
    expect(column.classList.contains("hidden")).toBe(true);
    // Keep-alive: the panel host is hidden, NOT unmounted.
    expect(screen.getByTestId("epic-sidebar-host-stub")).not.toBeNull();
    expect(screen.getByTestId("epic-rail-live-stub").dataset.orientation).toBe(
      "vertical",
    );
    expect(
      screen
        .getByTestId("epic-sidebar-resize-handle")
        .classList.contains("hidden"),
    ).toBe(true);

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, false);
    });
    expect(column.classList.contains("hidden")).toBe(false);
    expect(screen.getByTestId("epic-rail-live-stub").dataset.orientation).toBe(
      "horizontal",
    );
  });

  it("draws the vertical strip before the panel for side=left and after it for side=right", () => {
    const handle = buildSessionHandle(EPIC_ID);
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    const view = renderColumnWithSession(handle);
    const children = (): readonly Element[] => {
      const row = screen.getByTestId("epic-sidebar-column").parentElement;
      if (row === null) throw new Error("column must have a parent");
      return Array.from(row.children);
    };
    const strip = (): Element => screen.getByTestId("epic-rail-live-stub");
    const panelAt = (): number =>
      children().indexOf(screen.getByTestId("epic-sidebar-column"));
    const stripAt = (): number =>
      children().findIndex((child) => child.contains(strip()));

    expect(stripAt()).toBeLessThan(panelAt());

    view.rerender(
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <div className="flex">
            <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="right" />
          </div>
        </EpicSessionContext.Provider>
      </TooltipProvider>,
    );

    expect(stripAt()).toBeGreaterThan(panelAt());
  });

  it("mounts exactly one rail: the vertical strip when collapsed, the horizontal row when expanded", () => {
    renderColumnWithSession(buildSessionHandle(EPIC_ID));
    expect(screen.getAllByTestId("epic-rail-live-stub")).toHaveLength(1);

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    expect(screen.getAllByTestId("epic-rail-live-stub")).toHaveLength(1);
  });

  it("uses the static rail for the collapsed strip before the session opens", () => {
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    renderColumn();

    expect(
      screen.getByTestId("epic-rail-static-stub").dataset.orientation,
    ).toBe("vertical");
    expect(screen.queryByTestId("epic-rail-live-stub")).toBeNull();
  });

  it("toggles the left panel collapse state through the configurable shortcut action", () => {
    renderColumn();

    const column = screen.getByTestId("epic-sidebar-column");
    expect(column.dataset.collapsed).toBe("false");

    act(() => {
      expect(dispatchAction("app.sidebar.toggle", KEYBINDING_ROUTER)).toBe(
        true,
      );
    });

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(column.dataset.collapsed).toBe("true");
    expect(column.classList.contains("hidden")).toBe(true);

    act(() => {
      expect(dispatchAction("app.sidebar.toggle", KEYBINDING_ROUTER)).toBe(
        true,
      );
    });

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(column.dataset.collapsed).toBe("false");
    expect(column.classList.contains("hidden")).toBe(false);
  });

  it("applies the persisted width and resets it on handle double-click", () => {
    act(() => {
      useLeftPanelStore.getState().setSidebarWidthPx(480);
    });
    renderColumn();

    const column = screen.getByTestId("epic-sidebar-column");
    expect(column.style.width).toBe("480px");

    fireEvent.doubleClick(screen.getByTestId("epic-sidebar-resize-handle"));
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX}px`);
  });

  // Bug #1: the rail is mocked out in this file, so the widest-mounted-rail
  // floor is exercised directly through its store rather than through a real
  // rail's own measurement (that measurement is covered in
  // `epic-sidebar-rail.test.tsx`).
  it("widens the panel past the persisted width for a wider mounted rail, and settles back once it unmounts", () => {
    // Above the default, so the widening is the floor's doing and not the
    // persisted width's.
    const floorPx = DEFAULT_SIDEBAR_WIDTH_PX + 80;
    expect(floorPx).toBeLessThanOrEqual(MAX_SIDEBAR_WIDTH_PX);
    act(() => {
      useSidebarRailWidthStore
        .getState()
        .setRailNaturalWidthPx("other-tab", floorPx);
    });
    renderColumn();
    expect(screen.getByTestId("epic-sidebar-column").style.width).toBe(
      `${String(floorPx)}px`,
    );

    act(() => {
      useSidebarRailWidthStore.getState().clearRailNaturalWidthPx("other-tab");
    });

    expect(screen.getByTestId("epic-sidebar-column").style.width).toBe(
      `${DEFAULT_SIDEBAR_WIDTH_PX}px`,
    );
  });

  it("nudges the committed width with arrow keys from the handle", () => {
    renderColumn();
    const handle = screen.getByTestId("epic-sidebar-resize-handle");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX + 24,
    );

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );
  });

  // jsdom has no layout, so the handle's two measurements are stubbed: the
  // flex row (drag-time half-row cap) and the panel column (start width).
  function setUpDragSurface(): {
    readonly handle: HTMLElement;
    readonly column: HTMLElement;
  } {
    renderColumn();
    const handle = screen.getByTestId("epic-sidebar-resize-handle");
    const column = screen.getByTestId("epic-sidebar-column");
    const flexRow = handle.parentElement;
    if (flexRow === null) throw new Error("resize handle must have a parent");
    vi.spyOn(flexRow, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1000, 800),
    );
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, DEFAULT_SIDEBAR_WIDTH_PX, 800),
    );
    return { handle, column };
  }

  it("drags with per-frame style.width mutation and commits once on release", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX + 100,
        clientY: 10,
        button: 0,
      }),
    );

    // Per-frame DOM mutation only; the store still holds the old width.
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX + 100}px`);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX + 100,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX + 100,
    );
  });

  it("clamps the drag between the px floor and half the layout row", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    // Far right: capped at min(MAX_SIDEBAR_WIDTH_PX, 1000 * 0.5) = 500.
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 5000,
        clientY: 10,
        button: 0,
      }),
    );
    expect(MAX_SIDEBAR_WIDTH_PX).toBeGreaterThan(500);
    expect(column.style.width).toBe("500px");

    // Far left: floored at MIN_SIDEBAR_WIDTH_PX.
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: -5000,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.width).toBe(`${MIN_SIDEBAR_WIDTH_PX}px`);

    // Move back under the 200px floor but above the 124px collapse threshold
    // so release commits the floor width instead of collapsing.
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 150,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.width).toBe(`${MIN_SIDEBAR_WIDTH_PX}px`);

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 150,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      MIN_SIDEBAR_WIDTH_PX,
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
  });

  it("keeps a live drag from going narrower than the widest mounted rail's reported floor", () => {
    act(() => {
      useSidebarRailWidthStore
        .getState()
        .setRailNaturalWidthPx("other-tab", 260);
    });
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    // Far left: would floor at the static MIN_SIDEBAR_WIDTH_PX (200) without
    // the fix; the mounted rail's own 260px floor wins instead.
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: -5000,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.width).toBe("260px");

    // Release under the 260px floor but above its 154px collapse threshold so
    // the floor width commits instead of collapsing.
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 200,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 200,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(260);
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
  });

  it("dims the panel while held past the collapse point and collapses on release without overwriting the stored width", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );

    expect(column.style.width).toBe(`${MIN_SIDEBAR_WIDTH_PX}px`);
    expect(column.style.opacity).toBe("0.5");
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(column.dataset.collapsed).toBe("true");
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );
    expect(column.style.opacity).toBe("");
  });

  it("clears the collapse dim and commits the width when dragged back above the collapse point before release", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");

    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 160,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("");
    expect(column.style.width).toBe(`${MIN_SIDEBAR_WIDTH_PX}px`);

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 160,
        clientY: 10,
        button: 0,
      }),
    );

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      MIN_SIDEBAR_WIDTH_PX,
    );
    expect(column.style.opacity).toBe("");
  });

  it("clears the collapse dim, restores the width, and stays open on pointer-cancel while dimmed", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 9,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 9,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");

    fireEvent(
      handle,
      pointerEvent("pointercancel", {
        pointerId: 9,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );

    expect(column.style.opacity).toBe("");
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX}px`);
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );
  });

  it("reopens at the pre-drag width after a drag-collapse", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);

    act(() => {
      useLeftPanelStore.getState().toggleMainCollapsed(TAB_ID);
    });

    expect(column.dataset.collapsed).toBe("false");
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX}px`);
  });

  it("scales the collapse point with a wider mounted rail floor", () => {
    act(() => {
      useSidebarRailWidthStore
        .getState()
        .setRailNaturalWidthPx("other-tab", 260);
    });
    const { handle, column } = setUpDragSurface();

    // At a 260px floor the collapse midpoint is (260 + 48) / 2 = 154px.
    // Releasing at 170 stores the 260px floor without collapsing.
    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 170,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("");
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 170,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(260);

    // Releasing at 140 (below 154) collapses instead.
    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 8,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 8,
        clientX: 140,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 8,
        clientX: 140,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
  });

  it("leaves the left task list collapsed state unchanged when drag-collapsing the task sidebar", () => {
    expect(useSideTabStripStore.getState().collapsed).toBe(false);
    const { handle } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(useSideTabStripStore.getState().collapsed).toBe(false);
  });

  it("does not collapse when pointerup lands above the collapse point after a dimmed move with no intervening move", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 110,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 140,
        clientY: 10,
        button: 0,
      }),
    );

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      MIN_SIDEBAR_WIDTH_PX,
    );
    expect(column.style.opacity).toBe("");
  });

  it("collapses when pointerup lands below the collapse point after an undimmed move with no intervening move", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 140,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("");

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 110,
        clientY: 10,
        button: 0,
      }),
    );

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(column.dataset.collapsed).toBe("true");
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );
    expect(column.style.opacity).toBe("");
  });

  it("cancels a dimmed drag on lostpointercapture for the same pointerId and releases the resize lock for a new drag", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");

    fireEvent(
      handle,
      pointerEvent("lostpointercapture", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );

    expect(column.style.opacity).toBe("");
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX}px`);
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);

    // A later release for the ended pointerId does not collapse or commit.
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );

    // A fresh drag commits, proving the global panel-resize lock was released.
    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 8,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 8,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX + 60,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 8,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX + 60,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX + 60,
    );
  });

  it("ignores lostpointercapture for a different pointerId during a drag", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 7,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");

    fireEvent(
      handle,
      pointerEvent("lostpointercapture", {
        pointerId: 99,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.opacity).toBe("0.5");
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);

    fireEvent(
      handle,
      pointerEvent("pointerup", {
        pointerId: 7,
        clientX: 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(column.dataset.collapsed).toBe("true");
  });

  it("restores the pre-drag inline width on pointer-cancel without committing", () => {
    const { handle, column } = setUpDragSurface();

    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 9,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX,
        clientY: 10,
        button: 0,
      }),
    );
    fireEvent(
      handle,
      pointerEvent("pointermove", {
        pointerId: 9,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX + 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX + 80}px`);

    fireEvent(
      handle,
      pointerEvent("pointercancel", {
        pointerId: 9,
        clientX: DEFAULT_SIDEBAR_WIDTH_PX + 80,
        clientY: 10,
        button: 0,
      }),
    );
    expect(column.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX}px`);
    expect(useLeftPanelStore.getState().sidebarWidthPx).toBe(
      DEFAULT_SIDEBAR_WIDTH_PX,
    );
  });
});

describe("<EpicSidebarColumn /> panel task header", () => {
  beforeEach(() => {
    organization = labelledOrganization();
    window.localStorage.clear();
    useLeftPanelStore.setState({
      mainCollapsedByTabId: {},
      sidebarWidthPx: DEFAULT_SIDEBAR_WIDTH_PX,
    });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  afterEach(() => {
    assistant.task = false;
    cleanup();
    useInitialChatHandoffStore.getState().resetForTests();
    useSelectionAuthorityStore.getState().reset();
    __getOpenEpicRegistryForTests().disposeAll();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("keeps the real task header title-only while the pool serves", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    mountTestSelectionAuthority({ hosts: [] });

    renderColumn();

    expect(
      screen.getByTestId("epic-sidebar-task-header").textContent,
    ).toContain("Header Task");
    expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
  });

  it("keeps the task title pencil present and enabled for an authorized idle session", () => {
    const handle = buildEditableTitleSession([], "owner");
    useAuthStore.setState({ status: "signed-in" });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumnWithSession(handle);

    const pencil = screen.getByTestId(
      "epic-sidebar-task-header-rename",
    ) as HTMLButtonElement;
    expect(pencil.disabled).toBe(false);
    fireEvent.click(pencil);
    expect(
      screen.getByTestId("epic-sidebar-task-header-title-input"),
    ).not.toBeNull();
  });

  it.each([
    ["the assistant task", true, "tracy-glyph", "side-tab-monogram-chip"],
    ["another task", false, "side-tab-monogram-chip", "tracy-glyph"],
  ])("marks the header of %s", (_task, isAssistant, drawn, absent) => {
    assistant.task = isAssistant;
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumn();

    const header = within(screen.getByTestId("epic-sidebar-task-header"));
    expect(header.getByTestId(drawn)).toBeTruthy();
    expect(header.queryByTestId(absent)).toBeNull();
  });

  it("offers no rename of the assistant task", () => {
    assistant.task = true;
    const handle = buildEditableTitleSession([], "owner");
    useAuthStore.setState({ status: "signed-in" });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumnWithSession(handle);

    expect(
      screen.getByTestId("epic-sidebar-task-header").textContent,
    ).toContain("Header Task");
    expect(screen.queryByTestId("epic-sidebar-task-header-rename")).toBeNull();
  });

  it("keeps the task title pencil present but disabled while the title key is busy", async () => {
    const writes: EpicWriteCommandIntent[] = [];
    const handle = buildEditableTitleSession(writes, "owner");
    useAuthStore.setState({ status: "signed-in" });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    const submission = handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Queued title",
      updatedAt: 1,
    });
    if (submission === "busy")
      throw new Error("the idle title field was unexpectedly occupied");
    expect(await submission).not.toBeNull();
    await handle.flush();

    renderColumnWithSession(handle);

    const pencil = screen.getByTestId(
      "epic-sidebar-task-header-rename",
    ) as HTMLButtonElement;
    expect(pencil.disabled).toBe(true);
    fireEvent.click(pencil);
    fireEvent.keyDown(pencil, { key: "Enter", code: "Enter" });
    expect(
      screen.queryByTestId("epic-sidebar-task-header-title-input"),
    ).toBeNull();
  });

  it("keeps the panel rename control absent for a denied user while the real title key is occupied", async () => {
    const writes: EpicWriteCommandIntent[] = [];
    const handle = buildEditableTitleSession(writes, "owner");
    useAuthStore.setState({ status: "signed-in" });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    const commandId = await handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Occupied title",
      updatedAt: 1,
    });
    expect(commandId).not.toBeNull();
    await handle.flush();
    expect(handle.store.getState().occupiedWriteFields["epic-title"]).toBe(
      true,
    );
    handle.store.setState({
      permissionRole: null,
      confirmedPermissionRole: null,
    });

    renderColumnWithSession(handle);

    expect(handle.store.getState().occupiedWriteFields["epic-title"]).toBe(
      true,
    );
    expect(screen.queryByTestId("epic-sidebar-task-header-rename")).toBeNull();
  });

  it("keeps the task title pencil absent without a grant while the title key is idle", () => {
    const handle = buildEditableTitleSession([], null);
    useAuthStore.setState({ status: "signed-in" });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumnWithSession(handle);
    expect(screen.queryByTestId("epic-sidebar-task-header-rename")).toBeNull();
  });

  it("never draws a sent task's pencil enabled while its role is pending, and enables it when the role arrives", () => {
    const handle = buildEditableTitleSession([], null);
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "Owner", email: "o@example.com" },
    });
    registerInitialChatHandoff({
      hostId: "test-host",
      userId: "user-1",
      epicId: EPIC_ID,
      chatId: "chat-1",
      content: { type: "doc", content: [] },
      settings: {
        ultracode: false,
        harnessId: "codex",
        model: "codex-test",
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "epic",
        profileId: null,
      },
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "msg-1",
      clientActionId: "cai-1",
      createdAt: 1,
    });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumnWithSession(handle);

    const pending = screen.getByTestId("epic-sidebar-task-header-rename");
    expect(pending).toHaveProperty("disabled", true);
    expect(pending.dataset.retainEnabledAppearance).toBeUndefined();

    act(() => {
      handle.store.setState({ permissionRole: "owner" });
    });
    const granted = screen.getByTestId("epic-sidebar-task-header-rename");
    expect(granted).toHaveProperty("disabled", false);
    expect(granted.dataset.retainEnabledAppearance).toBeUndefined();
  });

  it("keeps an open panel title draft when a queued task-title write makes the field busy", async () => {
    const writes: EpicWriteCommandIntent[] = [];
    const handle = buildEditableTitleSession(writes, "owner");
    useAuthStore.setState({ status: "signed-in" });
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumnWithSession(handle);
    fireEvent.click(screen.getByTestId("epic-sidebar-task-header-rename"));
    const input = screen.getByTestId(
      "epic-sidebar-task-header-title-input",
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Panel title draft" } });

    const queued = handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Queued title",
      updatedAt: 1,
    });
    if (queued === "busy")
      throw new Error("the panel fixture's initial title write was refused");
    const commandId = await queued;
    expect(commandId).not.toBeNull();
    await handle.flush();
    expect(writes).toHaveLength(1);
    expect(handle.store.getState().occupiedWriteFields["epic-title"]).toBe(
      true,
    );

    fireEvent.keyDown(input, { key: "Enter" });

    expect(
      screen.getByTestId("epic-sidebar-task-header-title-input"),
    ).not.toBeNull();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ title: "Queued title" });
  });

  it("tints the chip with the first colour of the task's labels", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    // Listed by name, so "Alpha" is the first whatever order they were added in.
    organization.setTaskLabels(EPIC_ID, [
      ownTaskLabel("Beta", "#ee5533"),
      ownTaskLabel("Alpha", "#3355ee"),
    ]);

    renderColumn();

    expect(screen.getByTestId("epic-sidebar-task-header")).not.toBeNull();
    expect(screen.getByText("Header Task")).not.toBeNull();
    const chip = screen.getByTestId("side-tab-monogram-chip");
    expect(chip.style.getPropertyValue("--side-tab-tint")).toBe("#3355ee");
  });

  it("falls back to the epic's auto tint when the task has no coloured label", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumn();

    const chip = screen.getByTestId("side-tab-monogram-chip");
    expect(chip.style.getPropertyValue("--side-tab-tint")).toBe(
      tabAutoTint(EPIC_ID),
    );
  });

  it("draws the upkeep menu only once the session is ready", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    const view = renderColumn();
    expect(screen.getByTestId("opening-more-stub")).not.toBeNull();
    expect(screen.queryByTestId("task-panel-more-menu-stub")).toBeNull();

    view.unmount();
    renderColumnWithSession(buildSessionHandle(EPIC_ID));
    expect(screen.queryByTestId("opening-more-stub")).toBeNull();
    expect(screen.getByTestId("task-panel-more-menu-stub")).not.toBeNull();
  });

  it("draws the name row first, over the rail and the panel, with the menu at its right end", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    renderColumnWithSession(buildSessionHandle(EPIC_ID));

    const header = screen.getByTestId("epic-sidebar-task-header");
    const menu = screen.getByTestId("task-panel-more-menu-stub");
    const rail = screen.getByTestId("epic-rail-live-stub");
    const host = screen.getByTestId("epic-sidebar-host-stub");
    const follows = (later: HTMLElement, earlier: HTMLElement): boolean =>
      (earlier.compareDocumentPosition(later) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0;
    expect(follows(rail, header)).toBe(true);
    expect(follows(host, rail)).toBe(true);
    // The menu is the last thing in the name row.
    const row = menu.parentElement;
    expect(row?.contains(header)).toBe(true);
    expect(row?.lastElementChild).toBe(menu);
    expect(row?.contains(rail)).toBe(false);
  });

  it("draws the name row over the rail before the session is open too", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    renderColumn();

    const header = screen.getByTestId("epic-sidebar-task-header");
    const rail = screen.getByTestId("epic-rail-static-stub");
    expect(
      header.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("draws no Close panel button, with the session open or not", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
    const view = renderColumn();
    expect(screen.queryByTestId("epic-sidebar-close")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close panel" })).toBeNull();

    view.unmount();
    renderColumnWithSession(buildSessionHandle(EPIC_ID));
    expect(screen.queryByTestId("epic-sidebar-close")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close panel" })).toBeNull();
  });

  it("shows no header while the panel is collapsed, and moves the task menu above the vertical rail", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");

    renderColumnWithSession(buildSessionHandle(EPIC_ID));
    expect(screen.getByTestId("epic-sidebar-task-header")).not.toBeNull();
    expect(screen.queryByTestId("epic-sidebar-collapsed-menu")).toBeNull();
    expect(screen.getAllByTestId("task-panel-more-menu-stub")).toHaveLength(1);

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });

    expect(screen.queryByTestId("epic-sidebar-task-header")).toBeNull();
    const collapsedMenu = screen.getByTestId("epic-sidebar-collapsed-menu");
    const rail = screen.getByTestId("epic-rail-live-stub");
    expect(
      (collapsedMenu.compareDocumentPosition(rail) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
    ).toBe(true);
    expect(screen.getAllByTestId("task-panel-more-menu-stub")).toHaveLength(1);
  });

  it("renders no header when the tab cannot be resolved", () => {
    renderColumn();

    expect(screen.queryByTestId("epic-sidebar-task-header")).toBeNull();
  });
});
