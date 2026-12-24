import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  Outlet,
  RouterProvider,
  useRouter,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import {
  readRulesEditForTests,
  resetRulesEditForTests,
  useRulesEdit,
  useRulesEditLifetime,
} from "@/components/settings/panels/permissions/rules-edit-store";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  promoteHistoryTabIntent,
  settingsTabIntent,
} from "@/lib/tab-navigation";
import { isStaleHistory } from "@/lib/history-search-admission";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
} from "@/lib/history-search";
import { historyScopeParamsSchema } from "@/lib/history-scope";
import { armHistoryModalScope } from "@/lib/history-scope-handoff";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { epicPathname } from "@/lib/routes";
import {
  useSystemModalPromotion,
  useSystemTabModalActions,
  useSystemTabModalController,
} from "@/stores/tabs/use-system-tab-modal";
import { restoreWindowWidth, setWindowWidth } from "@/__tests__/window-width";

vi.mock("@/components/settings/settings-modal-content", () => ({
  SettingsModalContent: () => <div data-testid="settings-body" />,
}));
vi.mock("@/components/epics/history-modal-content", () => ({
  HistoryModalContent: () => <div data-testid="history-body" />,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: (): string => "viewer-fixture",
}));

function ModalHost(): ReactNode {
  const modal = useSystemTabModalController();
  const settingsTabOpen = useTabsStore(
    (state) => state.systemTabs.settings !== null,
  );
  useRulesEditLifetime(
    modal.active?.kind === "settings" || settingsTabOpen,
    settingsTabOpen,
  );
  const promote = useSystemModalPromotion(modal.active);
  return (
    <DialogPrimitive.Root
      open={modal.active !== null}
      onOpenChange={(open) => {
        if (!open) modal.close();
      }}
    >
      {modal.active === null ? null : (
        <SystemTabModalSurface
          active={modal.active}
          editingTheme={false}
          onClose={modal.close}
          onPromote={promote}
        />
      )}
    </DialogPrimitive.Root>
  );
}

function Controls(): ReactNode {
  const modal = useSystemTabModalActions();
  const { enqueueDraft } = useRulesEdit();
  useEffect(() => {
    enqueueDraft({ section: "allow", text: "fixture rule" });
  }, [enqueueDraft]);
  const router = useRouter();
  return (
    <>
      <button
        type="button"
        data-testid="open-settings"
        onClick={() =>
          modal.openSettings({
            section: "permissions",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          })
        }
      >
        Open Settings
      </button>
      <button
        type="button"
        data-testid="open-history"
        onClick={() => modal.openHistory()}
      >
        Open History
      </button>
      <button
        type="button"
        data-testid="supersede-navigation"
        onClick={() =>
          activateTabIntent(
            router.navigate,
            settingsTabIntent("general"),
            undefined,
          )
        }
      >
        Supersede navigation
      </button>
    </>
  );
}

function seedTask(): { readonly path: string; readonly itemId: string } {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Task A");
  const ref = { kind: "epic" as const, id: tabId };
  const itemId = tabItemId(ref);
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: itemId, ref }],
    activeItemId: itemId,
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return { path: epicPathname({ epicId: "epic-a", tabId }), itemId };
}

function buildRouter(initialPath: string) {
  const root = createRootRoute({
    validateSearch: (raw) => ({
      ...raw,
      ...systemTabOverlaySearchSchema.parse(raw),
    }),
    component: () => (
      <>
        <ModalHost />
        <Controls />
        <Outlet />
      </>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <div data-testid="home-page" />,
  });
  const permissions = createRoute({
    getParentRoute: () => root,
    path: "/settings/permissions",
    component: () => <div data-testid="permissions-page" />,
  });
  const history = createRoute({
    getParentRoute: () => root,
    path: "/epics",
    validateSearch: (raw) => ({
      ...historySearchParamsSchema.parse(raw),
      ...historyScopeParamsSchema.parse(raw),
    }),
    component: () => <div data-testid="history-page" />,
  });
  const task = createRoute({
    getParentRoute: () => root,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="task-page" />,
  });
  const general = createRoute({
    getParentRoute: () => root,
    path: "/settings/general",
    component: () => <div data-testid="general-page" />,
  });
  return createRouter({
    routeTree: root.addChildren([home, permissions, general, task, history]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

beforeEach(() => {
  setWindowWidth(1024);
  setSystemModalsAvailable(true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  resetRulesEditForTests();
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  restoreWindowWidth();
  setSystemModalsAvailable(false);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  resetRulesEditForTests();
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
  __resetTabNavigationControllerForTesting();
});

describe("Settings modal promotion", () => {
  it("promotes the open section into its Settings tab", async () => {
    const task = seedTask();
    const router = buildRouter(task.path);
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByTestId("open-settings"));
    await screen.findByRole("dialog");
    fireEvent.click(
      screen.getByRole("button", { name: "Open Settings as a tab" }),
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/permissions");
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "settings", id: "settings" }),
      );
      expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
        openedAsTab: true,
        lastPath: "/settings/permissions",
      });
    });
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      router.history.back();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(task.path));
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("promotes History with its search and scope in the History tab route", async () => {
    const task = seedTask();
    const router = buildRouter(task.path);
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByTestId("open-history"));
    await screen.findByRole("dialog");
    useHistorySearchStore.setState({
      search: {
        ...DEFAULT_HISTORY_SEARCH,
        query: "compiler",
        repos: ["repo-a"],
      },
    });
    armHistoryModalScope("tasks");
    fireEvent.click(
      screen.getByRole("button", { name: "Open History as a tab" }),
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
      expect(useTabsStore.getState().systemTabs.history).toMatchObject({
        openedAsTab: true,
        lastPath: "/epics",
      });
    });
    expect(router.state.location.search).toMatchObject({
      historyQuery: "compiler",
      historyRepos: ["repo-a"],
      historyScope: "tasks",
    });
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => router.history.back());
    await waitFor(() => expect(router.state.location.pathname).toBe(task.path));
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("queue supersession reopens the History modal without keeping a History tab", async () => {
    __resetTabNavigationHydrationForTesting();
    const router = buildRouter("/");
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByTestId("open-history"));
    await screen.findByRole("dialog");
    fireEvent.click(
      screen.getByRole("button", { name: "Open History as a tab" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("historyOverlay"),
    );
    fireEvent.click(screen.getByTestId("supersede-navigation"));

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
      expect(screen.getByRole("dialog")).toBeTruthy();
    });
    expect(useTabsStore.getState().systemTabs.history).toBeNull();
  });

  it("removes a refused tab and returns the Rules edit to the open modal", async () => {
    __resetTabNavigationHydrationForTesting();
    const task = seedTask();
    const router = buildRouter(task.path);
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByTestId("open-settings"));
    await screen.findByRole("dialog");
    fireEvent.click(
      screen.getByRole("button", { name: "Open Settings as a tab" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      ),
    );
    fireEvent.click(screen.getByTestId("supersede-navigation"));

    await waitFor(() =>
      expect(useTabsStore.getState().systemTabs.settings).toBeNull(),
    );
    expect(router.state.location.search).toMatchObject({
      settingsOverlay: true,
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(readRulesEditForTests()).toMatchObject({
      handoffPending: false,
      edit: { drafts: [{ draft: { section: "allow", text: "fixture rule" } }] },
    });
  });

  it.each([
    { section: "permissions", handsOver: false },
    { section: "appearance", handsOver: true },
  ] as const)(
    "hands Appearance's open section over only from Appearance ($section), and takes it back when the tab is refused",
    async ({ section, handsOver }) => {
      __resetTabNavigationHydrationForTesting();
      const router = buildRouter(seedTask().path);
      render(<RouterProvider router={router} />);
      fireEvent.click(await screen.findByTestId("open-settings"));
      await screen.findByRole("dialog");
      act(() => useSettingsSectionStore.getState().setSection(section));
      fireEvent.click(
        screen.getByRole("button", { name: "Open Settings as a tab" }),
      );
      await waitFor(() =>
        expect(router.state.location.search).not.toHaveProperty(
          "settingsOverlay",
        ),
      );
      expect(useAppearancePageStore.getState().handoffPending).toBe(handsOver);

      fireEvent.click(screen.getByTestId("supersede-navigation"));
      await screen.findByRole("dialog");
      expect(useAppearancePageStore.getState().handoffPending).toBe(false);
    },
  );

  it("drops an in-flight History modal promotion when the account switches before the tab opens", async () => {
    bindAccountPreferences({ accountId: "account-a", legacyEmail: null });
    try {
      const task = seedTask();
      const router = buildRouter(task.path);
      render(<RouterProvider router={router} />);
      fireEvent.click(await screen.findByTestId("open-history"));
      await screen.findByRole("dialog");
      useHistorySearchStore.setState({
        search: {
          ...DEFAULT_HISTORY_SEARCH,
          query: "alice-secret",
          repos: ["repo-a"],
        },
      });
      armHistoryModalScope("tasks");

      fireEvent.click(
        screen.getByRole("button", { name: "Open History as a tab" }),
      );
      bindAccountPreferences({ accountId: "account-b", legacyEmail: null });

      await waitFor(() =>
        expect(router.state.location.search).not.toHaveProperty(
          "historyOverlay",
        ),
      );
      await act(async () => {
        await router.latestLoadPromise;
      });
      expect(router.state.location.pathname).toBe(task.path);
      expect(router.state.location.search).not.toHaveProperty("historyQuery");
      expect(useTabsStore.getState().systemTabs.history).toBeNull();
    } finally {
      bindAccountPreferences(null);
    }
  });

  it("stamps a promoted History tab navigation with the originating account when the account switches mid-flight", async () => {
    bindAccountPreferences({ accountId: "account-a", legacyEmail: null });
    try {
      const task = seedTask();
      const router = buildRouter(task.path);
      render(<RouterProvider router={router} />);
      await screen.findByTestId("task-page");

      act(() => {
        activateTabIntent(router.navigate, promoteHistoryTabIntent(), {
          search: { historyQuery: "alice-promoted" },
        });
        bindAccountPreferences({ accountId: "account-b", legacyEmail: null });
      });

      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/epics");
      });
      expect(isStaleHistory(router.state.location, undefined)).toBe(true);
    } finally {
      bindAccountPreferences(null);
    }
  });

  it("clears Settings search reveal and Rules edit handoffs when promotion aborts after an account switch before opening the tab", async () => {
    bindAccountPreferences({ accountId: "account-a", legacyEmail: null });
    try {
      const task = seedTask();
      const router = buildRouter(task.path);
      render(<RouterProvider router={router} />);
      fireEvent.click(await screen.findByTestId("open-settings"));
      await screen.findByRole("dialog");
      useSettingsSearchStore
        .getState()
        .requestReveal("permissions", "rules-anchor");
      expect(readRulesEditForTests().edit.drafts).toHaveLength(1);

      fireEvent.click(
        screen.getByRole("button", { name: "Open Settings as a tab" }),
      );
      bindAccountPreferences({ accountId: "account-b", legacyEmail: null });

      await waitFor(() =>
        expect(router.state.location.search).not.toHaveProperty(
          "settingsOverlay",
        ),
      );
      await act(async () => {
        await router.latestLoadPromise;
      });
      expect(useTabsStore.getState().systemTabs.settings).toBeNull();
      expect(useSettingsSearchStore.getState().handoffPending).toBe(false);
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(readRulesEditForTests().handoffPending).toBe(false);
      expect(readRulesEditForTests().edit.drafts).toEqual([]);
    } finally {
      useSettingsSearchStore.getState().endRevealHandoff();
      useSettingsSearchStore.setState({ pendingReveal: null });
      bindAccountPreferences(null);
    }
  });

  it("clears Settings search reveal and Rules edit handoffs when a rejected promotion does not reopen after an account switch", async () => {
    __resetTabNavigationHydrationForTesting();
    bindAccountPreferences({ accountId: "account-a", legacyEmail: null });
    try {
      const task = seedTask();
      const router = buildRouter(task.path);
      render(<RouterProvider router={router} />);
      fireEvent.click(await screen.findByTestId("open-settings"));
      await screen.findByRole("dialog");
      useSettingsSearchStore
        .getState()
        .requestReveal("permissions", "rules-anchor");
      expect(readRulesEditForTests().edit.drafts).toHaveLength(1);

      fireEvent.click(
        screen.getByRole("button", { name: "Open Settings as a tab" }),
      );
      await waitFor(() =>
        expect(router.state.location.search).not.toHaveProperty(
          "settingsOverlay",
        ),
      );

      bindAccountPreferences({ accountId: "account-b", legacyEmail: null });
      fireEvent.click(screen.getByTestId("supersede-navigation"));
      await act(async () => {
        await router.latestLoadPromise;
      });

      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useTabsStore.getState().systemTabs.settings).toBeNull();
      expect(useSettingsSearchStore.getState().handoffPending).toBe(false);
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(readRulesEditForTests().handoffPending).toBe(false);
      expect(readRulesEditForTests().edit.drafts).toEqual([]);
    } finally {
      useSettingsSearchStore.getState().endRevealHandoff();
      useSettingsSearchStore.setState({ pendingReveal: null });
      bindAccountPreferences(null);
    }
  });
});
