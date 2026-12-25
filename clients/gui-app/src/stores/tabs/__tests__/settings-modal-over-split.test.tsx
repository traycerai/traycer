/**
 * Settings as the modal over a split, on a window wider than a phone with the
 * modal's host mounted. A split restored with an epic on the left and Settings
 * on the right, with the epic focused, drops the pane (the split collapses to
 * the epic) without opening anything, and the Settings the person opens
 * afterwards resets its unsaved Rules edit when it closes. Opening and closing
 * it leaves a split's focused empty pane focused.
 */
vi.mock("@/components/settings/settings-modal-content", () => ({
  SettingsModalContent: () => <div data-testid="settings-body-probe" />,
}));
vi.mock("@/components/epics/history-modal-content", () => ({
  HistoryModalContent: () => <div data-testid="history-body-probe" />,
}));

import "@/components/settings/__tests__/settings-early-load-stand-in";
import { useEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type UseNavigateResult,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SystemTabModalHost } from "@/components/layout/dialogs/system-tab-modal-host";
import {
  readRulesEditForTests,
  resetRulesEditForTests,
  useRulesEdit,
  type RulesEditHandle,
} from "@/components/settings/panels/permissions/rules-edit-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { openShellSettings } from "@/lib/commands/actions/open-shell-settings";
import { openWorktreeAutoCleanupSettings } from "@/lib/worktree/open-auto-cleanup-settings";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  clearDesktopTabsPersistence,
  hydrateDesktopTabs,
} from "@/stores/tabs/desktop-tabs-persistence";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  DESKTOP_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

const rulesEdit: { current: RulesEditHandle | null } = { current: null };

function RulesEditProbe(): null {
  const handle = useRulesEdit();
  useEffect(() => {
    rulesEdit.current = handle;
  });
  return null;
}

function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => ({
      ...raw,
      ...systemTabOverlaySearchSchema.parse(raw),
    }),
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <SystemTabModalHost />
        <RulesEditProbe />
        <Outlet />
      </>
    ),
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

const EMPTY_PANE_RATIO = 0.37;
const EPIC_FOCUS_QUERY = "?focusedAt=7";

/** An epic on the left of a split whose empty right pane has the focus. */
function restoreSplitWithAnEmptyFocusedPane(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const epic = { kind: "epic" as const, id: tabId };
  const path = epicPathname({ epicId: "epic-a", tabId });
  hydrateDesktopTabs(
    {
      epicTabs: [{ id: tabId, epicId: "epic-a", name: "A" }],
      activeTabId: tabId,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      activeRoute: `${path}${EPIC_FOCUS_QUERY}`,
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "split",
            id: "split-a",
            left: { kind: "tab", ref: epic },
            right: { kind: "empty" },
            focusedSide: "right",
            routeBackingSide: "left",
            leftRatio: EMPTY_PANE_RATIO,
          },
        ],
        activeItemId: "split-a",
        systemTabs: { history: null, settings: null },
      },
    },
    true,
    null,
  );
  tabCommandCoordinator.setReconciliationReadyPromise(Promise.resolve());
  return path;
}

function restoreSplitWithHistoryOnTheRight(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const epic = { kind: "epic" as const, id: tabId };
  const history = { kind: "history" as const, id: "history" };
  hydrateDesktopTabs(
    {
      epicTabs: [{ id: tabId, epicId: "epic-a", name: "A" }],
      activeTabId: tabId,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      activeRoute: epicPathname({ epicId: "epic-a", tabId }),
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "split",
            id: "split-h",
            left: { kind: "tab", ref: epic },
            right: { kind: "tab", ref: history },
            focusedSide: "left",
            routeBackingSide: "left",
            leftRatio: 0.5,
          },
        ],
        activeItemId: "split-h",
        systemTabs: {
          history: {
            id: "history",
            kind: "history",
            name: "History",
            lastPath: "/epics",
          },
          settings: null,
        },
      },
    },
    true,
    null,
  );
  tabCommandCoordinator.setReconciliationReadyPromise(Promise.resolve());
  return epicPathname({ epicId: "epic-a", tabId });
}

function restoreSplitWithSettingsOnTheRight(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const epic = { kind: "epic" as const, id: tabId };
  const settings = { kind: "settings" as const, id: "settings" };
  const snapshot: DesktopPerWindowSnapshot = {
    epicTabs: [{ id: tabId, epicId: "epic-a", name: "A" }],
    activeTabId: tabId,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    activeRoute: epicPathname({ epicId: "epic-a", tabId }),
    tabStripLayout: {
      version: 2,
      items: [
        {
          kind: "split",
          id: "split-a",
          left: { kind: "tab", ref: epic },
          right: { kind: "tab", ref: settings },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "split-a",
      systemTabs: {
        history: null,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
        },
      },
    },
  };
  hydrateDesktopTabs(snapshot, true, null);
  tabCommandCoordinator.setReconciliationReadyPromise(Promise.resolve());
  return epicPathname({ epicId: "epic-a", tabId });
}

beforeEach(() => {
  window.localStorage.clear();
  setWindowWidth(DESKTOP_WIDTH);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  resetRulesEditForTests();
  __resetTabNavigationControllerForTesting();
  rulesEdit.current = null;
});

afterEach(() => {
  cleanup();
  clearDesktopTabsPersistence();
  restoreWindowWidth();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  resetRulesEditForTests();
  __resetTabNavigationControllerForTesting();
});

describe("a restored split holding the Settings page on a wide window", () => {
  it("drops the Settings pane after hydration without opening the modal, and a later open then close resets the Rules edit", async () => {
    const epicPath = restoreSplitWithSettingsOnTheRight();
    const router = buildRouter(epicPath);
    render(
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    });
    const [item] = useTabsStore.getState().items;
    expect(item).toMatchObject({
      kind: "tab",
      id: tabItemId({
        kind: "epic",
        id: useEpicCanvasStore.getState().openTabOrder[0] ?? "",
      }),
    });
    expect(useTabsStore.getState().items).toHaveLength(1);
    expect(router.state.location.pathname).toBe(epicPath);
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();

    await waitFor(() => expect(rulesEdit.current).not.toBeNull());
    act(() => {
      rulesEdit.current?.enqueueDraft({ section: "allow", text: "a rule" });
    });
    expect(readRulesEditForTests().edit.drafts).toHaveLength(1);
    const api = getSystemTabModalApi();
    if (api === null) throw new Error("modal api not published");
    act(() => {
      api.openSettings({
        section: "permissions",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: null,
      });
    });
    await screen.findByRole("dialog", { name: "Settings" });
    expect(readRulesEditForTests().edit.drafts).toHaveLength(1);

    act(() => {
      getSystemTabModalApi()?.close();
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    });
    expect(readRulesEditForTests().edit.drafts).toEqual([]);
  });
});

describe("a restored split holding the History page on a wide window", () => {
  it("drops the History pane after hydration without opening the modal", async () => {
    const epicPath = restoreSplitWithHistoryOnTheRight();
    const router = buildRouter(epicPath);
    render(
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(useTabsStore.getState().systemTabs.history).toBeNull();
    });
    expect(useTabsStore.getState().items).toHaveLength(1);
    expect(useTabsStore.getState().items[0]).toMatchObject({ kind: "tab" });
    expect(router.state.location.pathname).toBe(epicPath);
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");
    expect(screen.queryByRole("dialog", { name: "History" })).toBeNull();
  });
});

describe("Settings over a split whose empty pane is focused", () => {
  it.each([
    {
      opener: "the menu's openShellSettings",
      open: (navigate: UseNavigateResult<string>): void => {
        openShellSettings(navigate, undefined);
      },
    },
    {
      opener: "the auto-cleanup link",
      open: (navigate: UseNavigateResult<string>): void => {
        openWorktreeAutoCleanupSettings(navigate, null);
      },
    },
  ])(
    "keeps the empty pane focused through $opener and its Close",
    async ({ open }) => {
      const epicPath = restoreSplitWithAnEmptyFocusedPane();
      const router = buildRouter(`${epicPath}${EPIC_FOCUS_QUERY}`);
      render(
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>,
      );
      await waitFor(() => expect(getSystemTabModalApi()).not.toBeNull());
      expectEmptyPaneFocused();
      expect(router.state.location.search).toMatchObject({ focusedAt: 7 });

      act(() => {
        open(router.navigate);
      });
      await screen.findByRole("dialog", { name: "Settings" });
      expectEmptyPaneFocused();
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({ focusedAt: 7 });

      act(() => {
        getSystemTabModalApi()?.close();
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
      });
      expectEmptyPaneFocused();
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({ focusedAt: 7 });
    },
  );
});

function expectEmptyPaneFocused(): void {
  const [item] = useTabsStore.getState().items;
  expect(item).toMatchObject({
    kind: "split",
    id: "split-a",
    focusedSide: "right",
    routeBackingSide: "left",
    leftRatio: EMPTY_PANE_RATIO,
    right: { kind: "empty" },
  });
}
