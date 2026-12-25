/**
 * The task's "…" menu (`TaskPanelMoreMenu`) mounted by the real
 * `EpicSidebarColumn` while the desktop side column is collapsed to its
 * vertical strip: placement above the rail icons, session-ready gating,
 * single-instance invariant across collapse/expand transitions, status dot
 * on warning/danger, and live-region announcement while collapsed and after
 * an expanded → collapsed → expanded round trip.
 */
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_SIDEBAR_WIDTH_PX,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { setTaskTitleAction } from "@/lib/layout/arrangement-gestures";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSidebarRailWidthStore } from "@/stores/epics/sidebar-rail-width-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicConnectionStatus } from "@/components/epic-canvas/panels/epic-connection-pill";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const statusMock = vi.hoisted(() => {
  let current: EpicConnectionStatus = {
    severity: "steady",
    text: "All changes synced",
    sentences: ["All changes synced"],
    announcement: null,
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next: EpicConnectionStatus) => {
      current = next;
      for (const listener of listeners) listener();
    },
    reset: () => {
      current = {
        severity: "steady",
        text: "All changes synced",
        sentences: ["All changes synced"],
        announcement: null,
      };
    },
  };
});

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar", () => ({
  EpicLeftPanelHost: () => <div data-testid="epic-sidebar-host-stub" />,
  EpicLeftPanelLoadingHost: () => (
    <div data-testid="epic-sidebar-loading-stub" />
  ),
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

vi.mock("@/components/task-bots/task-panel/task-rail-scope", () => ({
  TaskRailScope: (props: { children: ReactNode }) => <>{props.children}</>,
}));

vi.mock("@/components/epic-canvas/panels/epic-connection-pill", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/epic-canvas/panels/epic-connection-pill")
  >("@/components/epic-canvas/panels/epic-connection-pill");
  return {
    ...actual,
    EpicConnectionStatusReader: (props: {
      readonly children: (status: EpicConnectionStatus) => ReactNode;
    }) => {
      const status = useSyncExternalStore(
        statusMock.subscribe,
        statusMock.getSnapshot,
      );
      return props.children(status);
    },
  };
});

vi.mock("@/components/epic-canvas/panels/epic-durability-plane", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/epic-canvas/panels/epic-durability-plane")
  >("@/components/epic-canvas/panels/epic-durability-plane")),
  useEpicDurabilityPlane: () => null,
}));

vi.mock("@/components/epic-canvas/panels/epic-usage-entry-point", () => ({
  TaskDashboardAction: () => null,
  TaskDashboardMenuDialog: () => null,
  EpicUsageMenuItem: () => null,
  EpicUsageMenuDialog: () => null,
}));

vi.mock("@/components/epic-canvas/panels/epic-sweep-action", () => ({
  EpicSweepAction: () => null,
  EpicSweepMenuFlow: () => null,
}));

vi.mock("@/components/epic-canvas/panels/epic-write-commands-dialog", () => ({
  EpicWriteCommandsDialog: () => null,
}));

vi.mock("@/components/soundtrack/soundtrack-playback-controls", () => ({
  SoundtrackMenuItems: () => null,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicSnapshotLoaded: () => true,
    useEpicShown: () => true,
    useEpicSnapshotFetchError: () => null,
    useEpicDurabilityView: () => ({
      kind: "stated" as const,
      status: "protected" as const,
    }),
    useEpicDurabilityPauseReason: () => null,
    useEpicArtifactRecords: () => [],
    useEpicSnapshotMeta: () => ({ epicLight: { title: "Task" } }),
  };
});

const EPIC_ID = "collapsed-menu-epic";
const TAB_ID = "collapsed-menu-tab";

function buildSessionHandle(): OpenedStoreForTest {
  return openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
}

function QueryWrapper(props: { readonly children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
}

function renderColumn(handle: OpenedStoreForTest | null) {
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

function follows(later: HTMLElement, earlier: HTMLElement): boolean {
  return (
    (earlier.compareDocumentPosition(later) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
}

describe("EpicSidebarColumn collapsed strip task menu", () => {
  beforeEach(() => {
    window.localStorage.clear();
    statusMock.reset();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useLeftPanelStore.setState({
      mainCollapsedByTabId: {},
      sidebarWidthPx: DEFAULT_SIDEBAR_WIDTH_PX,
    });
    useSidebarRailWidthStore.setState({ naturalWidthPxByTabId: {} });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Header Task");
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("mounts epic-sidebar-collapsed-menu holding task-panel-more above the vertical rail when collapsed", () => {
    const handle = buildSessionHandle();
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    renderColumn(handle);

    const wrapper = screen.getByTestId("epic-sidebar-collapsed-menu");
    const more = within(wrapper).getByTestId("task-panel-more");
    const rail = screen.getByTestId("epic-rail-live-stub");
    expect(rail.dataset.orientation).toBe("vertical");
    expect(follows(rail, wrapper)).toBe(true);
    expect(follows(rail, more)).toBe(true);
    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);
    handle.dispose();
  });

  it("does not mount the collapsed menu before the session is ready", () => {
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    renderColumn(null);

    expect(screen.queryByTestId("epic-sidebar-collapsed-menu")).toBeNull();
    expect(screen.queryByTestId("task-panel-more")).toBeNull();
  });

  it("keeps exactly one task-panel-more across expanded, collapsed, and expanded again", () => {
    const handle = buildSessionHandle();
    renderColumn(handle);

    expect(screen.queryByTestId("epic-sidebar-collapsed-menu")).toBeNull();
    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    expect(screen.getByTestId("epic-sidebar-collapsed-menu")).not.toBeNull();
    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, false);
    });
    expect(screen.queryByTestId("epic-sidebar-collapsed-menu")).toBeNull();
    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);
    handle.dispose();
  });

  it("draws the chosen buttons in the title row alone: none on the collapsed strip, whose menu has no pins", async () => {
    const handle = buildSessionHandle();
    act(() => {
      setTaskTitleAction("workerOffice", true);
    });
    renderColumn(handle);
    expect(screen.getByRole("button", { name: "Worker office" })).toBeTruthy();

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    expect(screen.queryByRole("button", { name: "Worker office" })).toBeNull();
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));
    expect(
      screen.getByRole("menuitem", { name: "Worker office" }),
    ).toBeTruthy();
    expect(screen.queryAllByTestId(/^task-title-pin-/)).toEqual([]);
    handle.dispose();
  });

  it("shows the status dot on warning and danger while collapsed, and clears it when calm", () => {
    const handle = buildSessionHandle();
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    renderColumn(handle);

    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();

    act(() => {
      statusMock.set({
        severity: "warning",
        text: "Reconnecting…",
        sentences: ["Reconnecting to server"],
        announcement: null,
      });
    });
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-warning",
    );

    act(() => {
      statusMock.set({
        severity: "danger",
        text: "Offline",
        sentences: ["Disconnected."],
        announcement: "Disconnected.",
      });
    });
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-destructive",
    );

    act(() => {
      statusMock.set({
        severity: "steady",
        text: "All changes synced",
        sentences: ["All changes synced"],
        announcement: null,
      });
    });
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    handle.dispose();
  });

  it("announces a warning in the live region while collapsed and still announces after an expanded → collapsed → expanded round trip", () => {
    const handle = buildSessionHandle();
    renderColumn(handle);

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });

    const warningMessage =
      "Offline. Some recent changes are still being saved. Keep this window open.";
    act(() => {
      statusMock.set({
        severity: "warning",
        text: "Offline — saving changes…",
        sentences: [warningMessage],
        announcement: warningMessage,
      });
    });

    const collapsedStatuses = screen.getAllByRole("status");
    expect(
      collapsedStatuses.some((el) => el.textContent === warningMessage),
    ).toBe(true);

    // Round trip back to expanded: still one menu, and a new warning announces.
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, false);
    });
    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);

    const recoveryWarning =
      "A recent change was refused and has not been applied. Make it again to retry.";
    act(() => {
      statusMock.set({
        severity: "danger",
        text: "Change not saved",
        sentences: [recoveryWarning],
        announcement: recoveryWarning,
      });
    });

    const expandedStatuses = screen.getAllByRole("status");
    expect(
      expandedStatuses.some((el) => el.textContent === recoveryWarning),
    ).toBe(true);
    handle.dispose();
  });

  it("shows the grey activity dot and pending-change name on the collapsed strip when records are held while calm", () => {
    const handle = buildSessionHandle();
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
      handle.store.setState({
        poolReplacementReparentFailures: [
          {
            state: "abandoned",
            commandId: "cmd-reparent-1",
            intent: {
              kind: "reparent-artifact",
              artifactId: "spec-1",
              parentId: null,
            },
          },
        ],
      });
    });
    renderColumn(handle);

    const wrapper = screen.getByTestId("epic-sidebar-collapsed-menu");
    const more = within(wrapper).getByTestId("task-panel-more");
    expect(
      within(more).getByTestId("task-panel-more-status").className,
    ).toContain("bg-muted-foreground");
    expect(more.getAttribute("aria-label")).toBe("More: 1 pending change");
    handle.dispose();
  });
});
