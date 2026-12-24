/**
 * Settings on a window wider than a phone, once the app is up (the modal's
 * host has published its API), is only the modal, whichever way the controller
 * reaches it: a Settings intent, or an external `/settings/<section>` location
 * (a deep link or a restored route). Opening it adds no history entry. Driven
 * through the real router, the real tab navigation controller and its route
 * bridge; the resize-driven hook is covered in `settings-page-becomes-modal`.
 */
import { useRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { useSandboxesTab } from "@/components/settings/panels/sandboxes-tab-state";
import { useSettingsAnchorReveal } from "@/components/settings/use-settings-anchor-reveal";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
  settingsTabIntent,
} from "@/lib/tab-navigation";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { Route as DiagnosticsRoute } from "@/routes/settings.diagnostics";
import { Route as MachineSetupRoute } from "@/routes/settings.machine-setup";
import { Route as WorktreesRoute } from "@/routes/settings.worktrees";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

/** The Sandboxes page's own tab state, and the watcher that spends its reveal. */
function SandboxesPageProbe() {
  const { tab, selectTab } = useSandboxesTab("personal");
  const paneRef = useRef<HTMLDivElement | null>(null);
  useSettingsAnchorReveal("sandboxes", paneRef);
  return (
    <div ref={paneRef}>
      <button
        type="button"
        data-testid="sandboxes-tab"
        onClick={() => selectTab("list")}
      >
        {tab}
      </button>
    </div>
  );
}

function buildRouter(initialEntries: ReadonlyArray<string>) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <Outlet />
      </>
    ),
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const settingsRoutes = ["providers", "host", "general"].map((section) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: `/settings/${section}`,
      component: () => <div data-testid="settings-route" />,
    }),
  );
  const sandboxesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/sandboxes",
    component: SandboxesPageProbe,
  });
  const aliases = [
    ["diagnostics", DiagnosticsRoute],
    ["machine-setup", MachineSetupRoute],
    ["worktrees", WorktreesRoute],
  ] as const;
  const redirects = aliases.map(([section, route]) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: `/settings/${section}`,
      beforeLoad: route.options.beforeLoad as (args: {
        preload: boolean;
      }) => void,
    }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren([
      epicRoute,
      ...settingsRoutes,
      sandboxesRoute,
      ...redirects,
    ]),
    history: createMemoryHistory({
      initialEntries: [...initialEntries],
    }),
  });
}

/** An epic tab in the strip, and the route that shows it. */
function seedEpicTab(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return epicPathname({ epicId: "epic-a", tabId });
}

function seedSettingsTab(): void {
  const ref = { kind: "settings" as const, id: "settings" };
  useTabsStore.setState((state) => ({
    ...state,
    items: [...state.items, { kind: "tab", id: tabItemId(ref), ref }],
    stripOrder: [...state.stripOrder, ref],
    systemTabs: {
      ...state.systemTabs,
      settings: {
        id: "settings",
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/general",
      },
    },
  }));
}

function seedHeldSettingsTab(): void {
  seedSettingsTab();
  useTabsStore.setState((state) => {
    const settings = state.systemTabs.settings;
    if (settings === null)
      throw new Error("Expected the Settings tab to be seeded");
    return {
      ...state,
      systemTabs: {
        ...state.systemTabs,
        settings: { ...settings, openedAsTab: true },
      },
    };
  });
}

beforeEach(() => {
  window.localStorage.clear();
  resetSandboxesPage();
  setWindowWidth(DESKTOP_WIDTH);
  publishModalApi();
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useHostsPageStore.getState().reset();
  resetSettingsOpenIntentForTests();
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  clearModalApi();
  restoreWindowWidth();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useHostsPageStore.getState().reset();
  resetSettingsOpenIntentForTests();
  __resetTabNavigationControllerForTesting();
});

it.each([
  ["diagnostics", DESKTOP_WIDTH],
  ["worktrees", PHONE_WIDTH],
] as const)(
  "applies the %s redirect only when the Settings entry is admitted",
  async (tab, width) => {
    setWindowWidth(width);
    const epicPath = seedEpicTab();
    const router = buildRouter([`/settings/${tab}`]);
    await router.load();
    expect(router.state.location.pathname).toBe("/settings/host");
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
    expect(useHostsPageStore.getState()).toMatchObject({
      tab: "overview",
      mobileDetailOpen: false,
    });

    render(<RouterProvider router={router} />);
    await waitFor(() => expect(useHostsPageStore.getState().tab).toBe(tab));
    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(
      width === PHONE_WIDTH,
    );
    if (width === PHONE_WIDTH) {
      expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
        "/settings/host",
      );
    } else {
      await waitFor(() =>
        expect(router.state.location.pathname).toBe(epicPath),
      );
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
      expect(useSettingsSectionStore.getState().section).toBe("host");
    }
    expect(router.history.canGoBack()).toBe(false);
  },
);

it("opens Setup from the Machine setup link once, not again on Back and Forward", async () => {
  setWindowWidth(PHONE_WIDTH);
  const router = buildRouter(["/settings/general"]);
  render(<RouterProvider router={router} />);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/general"),
  );
  act(() => router.history.push("/settings/machine-setup"));
  const tab = await screen.findByTestId("sandboxes-tab");
  await waitFor(() => expect(tab.textContent).toBe("setup"));
  fireEvent.click(tab);
  expect(tab.textContent).toBe("list");

  act(() => router.history.back());
  await waitFor(() => {
    expect(screen.queryByTestId("sandboxes-tab")).toBeNull();
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });
  act(() => router.history.forward());

  expect((await screen.findByTestId("sandboxes-tab")).textContent).toBe("list");
});

describe("a Settings intent on a wide window", () => {
  it("opens the modal over the current page and opens no Settings tab", async () => {
    const epicPath = seedEpicTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(
        router.navigate,
        settingsTabIntent("worktrees"),
        undefined,
      );
    });

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(router.state.location.pathname).toBe(epicPath);
    expect(useSettingsSectionStore.getState().section).toBe("worktrees");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    // Opening Settings adds no history entry, so Back never reopens it.
    expect(router.history.canGoBack()).toBe(false);
  });

  it("closes a Settings tab that was restored into the strip", async () => {
    const epicPath = seedEpicTab();
    seedSettingsTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(
        router.navigate,
        settingsTabIntent("general"),
        undefined,
      );
    });

    await waitFor(() => {
      expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    });
    expect(
      useTabsStore.getState().stripOrder.some((ref) => ref.kind === "settings"),
    ).toBe(false);
  });

  it("selects a held Settings tab for a Settings intent", async () => {
    const epicPath = seedEpicTab();
    seedHeldSettingsTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(router.navigate, settingsTabIntent("host"), undefined);
    });

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/host"),
    );
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
      openedAsTab: true,
      lastPath: "/settings/host",
    });
  });
});

describe("a /settings/<section> location on a wide window", () => {
  it("is replaced on a cold boot by the page beneath with the modal on that section", async () => {
    const epicPath = seedEpicTab();
    const router = buildRouter(["/settings/providers"]);
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useSettingsSectionStore.getState().section).toBe("providers");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    expect(router.history.canGoBack()).toBe(false);
  });

  it("is replaced after hydration in place, so one Back step does not land on a Settings path", async () => {
    const epicPath = seedEpicTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    await act(async () => {
      await router.navigate({
        to: "/settings/providers",
      });
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useSettingsSectionStore.getState().section).toBe("providers");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();

    act(() => {
      router.history.back();
    });
    await waitFor(() => {
      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
    });
    expect(router.state.location.pathname).toBe(epicPath);
  });

  it("keeps a held Settings tab on a cold boot from a Settings route", async () => {
    seedEpicTab();
    seedHeldSettingsTab();
    const router = buildRouter(["/settings/providers"]);
    render(<RouterProvider router={router} />);

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/providers"),
    );
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
      openedAsTab: true,
      lastPath: "/settings/providers",
    });
  });

  it("selects a held Settings tab when an external Settings route arrives", async () => {
    const epicPath = seedEpicTab();
    seedHeldSettingsTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    await act(async () => {
      await router.navigate({ to: "/settings/providers" });
    });

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/providers"),
    );
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
      openedAsTab: true,
      lastPath: "/settings/providers",
    });
  });
});

describe("the phone", () => {
  it("still materializes the Settings tab at /settings/providers for a Settings intent", async () => {
    setWindowWidth(PHONE_WIDTH);
    const epicPath = seedEpicTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(
        router.navigate,
        settingsTabIntent("providers"),
        undefined,
      );
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/providers");
    });
    expect(useTabsStore.getState().systemTabs.settings).not.toBeNull();
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
  });
});
