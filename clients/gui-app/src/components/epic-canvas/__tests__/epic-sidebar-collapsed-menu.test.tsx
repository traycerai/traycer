import { useState, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  TaskActionControl,
  type TaskActionSurface,
} from "@/components/epic-canvas/panels/task-action-control";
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

// "Move to…" looks the task up, which here never answers: no move is offered.
vi.mock(
  "@/hooks/epic/use-epic-get-task-contexts-query",
  async (importOriginal) => {
    const support =
      await import("@/components/layout/tabs/__tests__/task-menu-test-support");
    return {
      ...(await importOriginal<
        typeof import("@/hooks/epic/use-epic-get-task-contexts-query")
      >()),
      useEpicGetTaskContexts: support.taskContextsHookFrom(
        () => new Promise(() => undefined),
      ),
    };
  },
);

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
  TaskDashboardAction: (props: {
    readonly surface: TaskActionSurface;
    readonly onSelect: () => void;
  }) => (
    <TaskActionControl
      id="dashboard"
      surface={props.surface}
      menuTestId="task-dashboard-menu-item"
      disabled={false}
      count={0}
      onSelect={props.onSelect}
    />
  ),
  TaskDashboardMenuDialog: (props: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  }) => (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent data-testid="dashboard-dialog">
        <DialogTitle>Dashboard</DialogTitle>
      </DialogContent>
    </Dialog>
  ),
  EpicUsageMenuItem: () => null,
  EpicUsageMenuDialog: () => null,
}));

vi.mock("@/components/epic-canvas/panels/epic-sweep-action", () => ({
  EpicSweepAction: (props: {
    readonly surface: TaskActionSurface;
    readonly onSelect: () => void;
  }) => (
    <TaskActionControl
      id="cleanUpWorktrees"
      surface={props.surface}
      menuTestId="epic-sweep-menu-item"
      disabled={false}
      count={1}
      onSelect={props.onSelect}
    />
  ),
  EpicSweepMenuFlow: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="sweep-flow" /> : null,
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

  it("draws the chosen buttons at the bottom of the collapsed strip, opens their dialogs, and keeps pins in the collapsed menu", async () => {
    const handle = buildSessionHandle();
    act(() => {
      setTaskTitleAction("dashboard", true);
      setTaskTitleAction("cleanUpWorktrees", true);
    });
    renderColumn(handle);
    expect(screen.getByRole("button", { name: "Dashboard" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Clean up worktrees" }),
    ).toBeTruthy();

    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    const rail = screen.getByTestId("epic-rail-live-stub");
    const foot = screen.getByTestId("epic-sidebar-collapsed-actions");
    expect(follows(foot, rail)).toBe(true);

    const dashboard = within(foot).getByRole("button", { name: "Dashboard" });
    const sweep = within(foot).getByRole("button", {
      name: "Clean up worktrees",
    });
    const user = userEvent.setup();

    await user.click(dashboard);
    await screen.findByTestId("dashboard-dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(dashboard);

    await user.click(sweep);
    await screen.findByTestId("sweep-flow");

    await user.click(screen.getByTestId("task-panel-more"));
    expect(
      screen.queryByRole("button", { name: "Show Office next to the title" }),
    ).toBeNull();
    await user.click(screen.getByTestId("task-title-pin-dashboard"));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("task-title-action-dashboard")).toBeNull(),
    );
    expect(
      within(foot).getByRole("button", { name: "Clean up worktrees" }),
    ).toBeTruthy();
    expect(
      within(foot).queryByRole("button", { name: "Dashboard" }),
    ).toBeNull();
    expect(within(foot).queryByRole("button", { name: "Office" })).toBeNull();
    handle.dispose();
  });

  it("omits the collapsed actions footer when no actions are pinned", () => {
    const handle = buildSessionHandle();
    act(() => {
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    renderColumn(handle);

    expect(screen.queryByTestId("epic-sidebar-collapsed-actions")).toBeNull();
    handle.dispose();
  });

  it("does not reopen a collapsed-strip dialog after the session parks and returns", async () => {
    const handle = buildSessionHandle();
    act(() => {
      setTaskTitleAction("dashboard", true);
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    const { rerender } = renderColumn(handle);
    const user = userEvent.setup();

    await user.click(
      within(screen.getByTestId("epic-sidebar-collapsed-actions")).getByRole(
        "button",
        { name: "Dashboard" },
      ),
    );
    await screen.findByTestId("dashboard-dialog");

    rerender(
      <TooltipProvider>
        <EpicSessionContext.Provider value={null}>
          <div className="flex">
            <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
          </div>
        </EpicSessionContext.Provider>
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("dashboard-dialog")).toBeNull();

    rerender(
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <div className="flex">
            <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="left" />
          </div>
        </EpicSessionContext.Provider>
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("dashboard-dialog")).toBeNull();
    handle.dispose();
  });

  it("returns focus to a collapsed pinned button even when the click did not pre-focus it", async () => {
    const handle = buildSessionHandle();
    act(() => {
      setTaskTitleAction("dashboard", true);
      useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    });
    renderColumn(handle);

    const more = screen.getByTestId("task-panel-more");
    more.focus();
    expect(document.activeElement).toBe(more);

    const dashboard = within(
      screen.getByTestId("epic-sidebar-collapsed-actions"),
    ).getByRole("button", { name: "Dashboard" });
    fireEvent.click(dashboard);
    await screen.findByTestId("dashboard-dialog");

    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(dashboard);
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
