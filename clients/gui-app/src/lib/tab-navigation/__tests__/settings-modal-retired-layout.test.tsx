/**
 * Everything that can still name the retired Layout page opens Customization on
 * Layout presets, once: a link, the modal's saved section, and a
 * saved Settings tab, whether it owns the route or sits beside a task. The
 * real tab host draws the page, so a tab the app leaves stays mounted.
 */
import "@/components/settings/__tests__/appearance-empty-sections-test-mock";
import {
  addTask,
  resetSettingsPage,
  restoreSettingsPage,
} from "@/components/settings/__tests__/settings-page-test-mocks";
import {
  letLandingsEnd,
  openAppearanceSection,
} from "@/components/settings/__tests__/settings-surface-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type AnyRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { resolveSettingsTabIntent } from "@/lib/commands/actions/open-system-tab";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { navigateToLayoutArea } from "@/lib/settings-navigation";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  existingEpicTabIntent,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { Route as LayoutRoute } from "@/routes/settings.layout";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemPageBecomesModal,
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";
import { loadSettingsCode } from "@/components/settings/__tests__/settings-code-fixture";

await loadSettingsCode();

vi.mock("@/components/epic-tabs/epic-surface", () => ({
  EpicSurface: () => <div data-testid="task" />,
}));
vi.mock(
  "@/components/epic-canvas/surface-host/stable-tile-surface-host-switch",
  () => ({ STABLE_TILE_SURFACE_HOST_ENABLED: false }),
);

const shell: { modal: SystemTabModalApi | null } = { modal: null };

function Shell(): ReactNode {
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  useEffect(() => {
    shell.modal = modal;
    setSystemTabModalApi(modal);
    return () => setSystemTabModalApi(null);
  }, [modal]);
  return (
    <>
      <TabNavigationRouteBridge />
      {modal.active?.kind === "settings" ? (
        <SettingsModalContent section={modal.active.section} />
      ) : null}
      <TopLevelTabHost />
    </>
  );
}

const browserHistories: Array<RouterHistory> = [];

/** The page's own history, whose `pushState` and `replaceState` it patches. */
function browserHistory(): RouterHistory {
  const history = createBrowserHistory();
  browserHistories.push(history);
  return history;
}

/** Takes the app down, as a reload or the end of a case does. */
function closeApp(): void {
  cleanup();
  for (const history of browserHistories.splice(0)) history.destroy();
}

/** What a page route waits on before it commits. */
const pageLoad: { until: Promise<void> | null } = { until: null };

/** Starts the app at `history`, with nothing read yet, as a launch does. */
function openRouter(history: RouterHistory) {
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: Shell,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/epics/$epicId/$tabId",
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings/appearance",
        loader: async () => {
          await pageLoad.until;
        },
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings/layout",
        beforeLoad: LayoutRoute.options.beforeLoad as () => void,
      }),
    ]),
    history,
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function historyAt(entries: ReadonlyArray<string>): RouterHistory {
  return createMemoryHistory({
    initialEntries: [...entries],
    initialIndex: entries.length - 1,
  });
}

/** The desktop app's: it can step back to where the page was opened from. */
function savedHistoryAt(entries: ReadonlyArray<string>): RouterHistory {
  const windowId = "retired-layout";
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${windowId}`,
    JSON.stringify({ entries, index: entries.length - 1 }),
  );
  return createPersistentMemoryHistory(null, windowId);
}

/** Runs `open`, and goes to a task before the Settings page it opens commits. */
async function replaceBeforeItLoads(
  router: AnyRouter,
  open: () => void,
  task: { readonly epicId: string; readonly tabId: string },
): Promise<void> {
  let finishLoading: () => void = () => undefined;
  pageLoad.until = new Promise((resolve) => {
    finishLoading = resolve;
  });
  act(open);
  await act(async () => {
    activateTabIntent(
      router.navigate,
      existingEpicTabIntent({ ...task, focus: undefined }),
      undefined,
    );
    finishLoading();
    await router.latestLoadPromise;
  });
  pageLoad.until = null;
}

function settingsModal(): SystemTabModalApi {
  if (shell.modal === null) throw new Error("the shell is not mounted");
  return shell.modal;
}

const SETTINGS_REF = { kind: "settings", id: "settings" } as const;

function tabItem(ref: Extract<StripItem, { kind: "tab" }>["ref"]): StripItem {
  return { kind: "tab", id: tabItemId(ref), ref };
}

/** The strip as this device saved it, read back by the store's own hydration. */
async function restoreStrip(
  items: ReadonlyArray<StripItem>,
  settings: { readonly lastPath: string; readonly heldAsTab: boolean } | null,
): Promise<void> {
  window.localStorage.setItem(
    storageName(useTabsStore.persist.getOptions()),
    JSON.stringify({
      state: {
        version: 2,
        items,
        activeItemId: items[0].id,
        systemTabs: {
          history: null,
          settings:
            settings === null
              ? null
              : {
                  ...SETTINGS_REF,
                  name: "Settings",
                  lastPath: settings.lastPath,
                  ...(settings.heldAsTab ? { openedAsTab: true } : {}),
                },
        },
      },
      version: 2,
    }),
  );
  await useTabsStore.persist.rehydrate();
  expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
    settings?.lastPath,
  );
}

async function restoreModalSection(section: string): Promise<void> {
  preferenceStorage.setItem(
    storageName(useSettingsSectionStore.persist.getOptions()),
    JSON.stringify({ state: { section }, version: 1 }),
  );
  await useSettingsSectionStore.persist.rehydrate();
  expect(useSettingsSectionStore.getState().section).toBe(section);
}

function storageName(options: { readonly name?: string }): string {
  if (options.name === undefined) throw new Error("the store saves nothing");
  return options.name;
}

async function sectionIsOpen(name: string): Promise<void> {
  await waitFor(() => {
    expect(openAppearanceSection()).toBe(name);
  });
}

async function pageIsGone(): Promise<void> {
  await waitFor(() => {
    expect(openAppearanceSection()).toBeNull();
  });
}

function expectAppearanceRowHighlighted(): void {
  expect(screen.queryByTestId("settings-sidebar-item-layout")).toBeNull();
  expect(
    screen.getByTestId("settings-sidebar-item-appearance").className,
  ).toContain("bg-accent text-accent-foreground");
}

const OPEN_APPEARANCE = {
  section: "appearance",
  resetToGeneral: false,
  tab: null,
  draft: null,
  hostId: null,
} as const;

beforeEach(() => {
  resetSettingsPage();
  letLandingsEnd();
  setSystemModalsAvailable(true);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  shell.modal = null;
  pageLoad.until = null;
});

afterEach(() => {
  closeApp();
  restoreSettingsPage();
  setSystemModalsAvailable(false);
  vi.restoreAllMocks();
});

describe("the retired Layout page", () => {
  it.each([
    { from: "link", width: DESKTOP_WIDTH },
    { from: "link", width: PHONE_WIDTH },
    { from: "saved section", width: DESKTOP_WIDTH },
    { from: "saved section", width: PHONE_WIDTH },
    { from: "saved page", width: PHONE_WIDTH },
  ])(
    "opens Layout presets once from a $from at width $width",
    async ({ from, width }) => {
      setWindowWidth(width);
      const task = addTask("epic-a");
      await restoreStrip(
        [tabItem(task.ref)],
        from === "saved page"
          ? { lastPath: "/settings/layout", heldAsTab: false }
          : null,
      );
      if (from === "saved section") await restoreModalSection("layout");
      // The modal opens in place, so a step back needs an entry before it.
      const router = openRouter(
        historyAt([
          task.path,
          from === "link" ? "/settings/layout" : task.path,
        ]),
      );
      await waitFor(() => expect(shell.modal).not.toBeNull());
      act(() => {
        if (from === "saved section") {
          settingsModal().openSettings({
            ...OPEN_APPEARANCE,
            section: useSettingsSectionStore.getState().section,
          });
        }
        if (from === "saved page") {
          activateTabIntent(
            router.navigate,
            resolveSettingsTabIntent({
              subSection: null,
              resetToGeneral: false,
            }),
            undefined,
          );
        }
      });

      await sectionIsOpen("Layout presets");
      // A phone's page has no rail; its route is what the header names.
      if (width === DESKTOP_WIDTH) expectAppearanceRowHighlighted();
      else expect(router.state.location.pathname).toBe("/settings/appearance");

      act(() => router.history.back());
      await pageIsGone();
      act(() => router.history.forward());
      await sectionIsOpen("Theme");

      act(() => router.history.back());
      await pageIsGone();
      act(() => settingsModal().openSettings(OPEN_APPEARANCE));
      await sectionIsOpen("Theme");
    },
  );

  it("moves nothing when the retired link is only preloaded", async () => {
    setWindowWidth(PHONE_WIDTH);
    const router = openRouter(historyAt(["/settings/appearance"]));
    await sectionIsOpen("Theme");
    act(() => {
      useAppearancePageStore.getState().setSection("diffViewer");
    });
    const pending = useSettingsSearchStore.getState().pendingReveal;

    await act(async () => {
      await router.preloadRoute({ to: "/settings/layout" });
    });

    expect(openAppearanceSection()).toBe("Diff viewer");
    expect(useSettingsSearchStore.getState().pendingReveal).toBe(pending);
    expect(router.state.location.pathname).toBe("/settings/appearance");
  });

  it("keeps a section picked by hand on the phone's page across Back and Forward", async () => {
    setWindowWidth(PHONE_WIDTH);
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref)], null);
    const router = openRouter(historyAt([task.path, "/settings/layout"]));
    await sectionIsOpen("Layout presets");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Composer" }));
    await sectionIsOpen("Composer");

    act(() => router.history.back());
    await pageIsGone();
    act(() => router.history.forward());

    await sectionIsOpen("Composer");
  });

  it.each([
    { opens: true, forward: "Layout presets" },
    // The link's visit is then all there was, and leaving ended it.
    { opens: false, forward: "Theme" },
  ])(
    "comes back to $forward when Layout settings was asked for on Layout presets too (it opened: $opens)",
    async ({ opens, forward }) => {
      setWindowWidth(PHONE_WIDTH);
      const task = addTask("epic-a");
      const other = addTask("epic-b");
      await restoreStrip([tabItem(task.ref), tabItem(other.ref)], null);
      const router = openRouter(historyAt([task.path, "/settings/layout"]));
      await sectionIsOpen("Layout presets");

      if (opens) {
        await act(async () => {
          navigateToLayoutArea(null);
          await router.latestLoadPromise;
        });
        act(() => router.history.back());
        await pageIsGone();
        act(() => router.history.forward());
      } else {
        await replaceBeforeItLoads(router, () => navigateToLayoutArea(null), {
          epicId: "epic-b",
          tabId: other.ref.id,
        });
        await pageIsGone();
        act(() => router.history.back());
      }

      await sectionIsOpen(forward);
    },
  );

  it("opens Layout presets in a saved Settings tab, which keeps what it shows while a task is in front", async () => {
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref), tabItem(SETTINGS_REF)], {
      lastPath: "/settings/layout",
      heldAsTab: true,
    });
    const router = openRouter(historyAt([task.path]));
    await waitFor(() => expect(shell.modal).not.toBeNull());
    act(() => {
      activateTabIntent(
        router.navigate,
        resolveSettingsTabIntent({ subSection: null, resetToGeneral: false }),
        undefined,
      );
    });
    await sectionIsOpen("Layout presets");
    expectAppearanceRowHighlighted();

    act(() => router.history.back());
    await pageIsGone();
    act(() => router.history.forward());
    await sectionIsOpen("Layout presets");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Composer" }));
    await sectionIsOpen("Composer");
    act(() => router.history.back());
    await pageIsGone();
    act(() => router.history.forward());
    await sectionIsOpen("Composer");
  });

  it("opens Layout presets once in a saved Settings tab beside the task that owns the route", async () => {
    const task = addTask("epic-a");
    const items: ReadonlyArray<StripItem> = [
      {
        kind: "split",
        id: "split-a",
        left: { kind: "tab", ref: task.ref },
        right: { kind: "tab", ref: SETTINGS_REF },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    ];
    await restoreStrip(items, {
      lastPath: "/settings/layout",
      heldAsTab: true,
    });
    const router = openRouter(historyAt([task.path]));

    await sectionIsOpen("Layout presets");
    expect(router.state.location.pathname).toBe(task.path);
    expectAppearanceRowHighlighted();
    expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
      "/settings/appearance",
    );

    cleanup();
    openRouter(historyAt([task.path]));
    await sectionIsOpen("Theme");
  });

  it("leaves the focus on the empty side of a saved split whose other side is the Settings tab", async () => {
    await restoreStrip(
      [
        {
          kind: "split",
          id: "split-a",
          left: { kind: "tab", ref: SETTINGS_REF },
          right: { kind: "empty" },
          focusedSide: "right",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      { lastPath: "/settings/layout", heldAsTab: true },
    );
    const router = openRouter(savedHistoryAt(["/settings/layout"]));

    await sectionIsOpen("Layout presets");
    expectAppearanceRowHighlighted();
    expect(useTabsStore.getState().items).toEqual([
      expect.objectContaining({ kind: "split", focusedSide: "right" }),
    ]);
    expect(router.state.location.state).not.toHaveProperty("retiredLayout");
    expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
      "/settings/appearance",
    );
  });

  it("does not open Layout presets again when a phone browser reloads the page it led to", async () => {
    setWindowWidth(PHONE_WIDTH);
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref)], null);
    window.history.replaceState(null, "", "/settings/layout");
    openRouter(browserHistory());
    await sectionIsOpen("Layout presets");
    expect(window.location.pathname).toBe("/settings/appearance");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Composer" }));
    await sectionIsOpen("Composer");

    // A reload keeps the entry and its state, and nothing the app held.
    closeApp();
    useSettingsSearchStore.setState({ pendingReveal: null });
    openRouter(browserHistory());
    await waitFor(() => {
      expect(tabNavigationController.hasHydrated()).toBe(true);
    });

    expect(useAppearancePageStore.getState().retiredVisit).toBeNull();
    expect(openAppearanceSection()).toBe("Theme");
  });

  it("takes only its own hint out of the entry a browser keeps", async () => {
    setWindowWidth(PHONE_WIDTH);
    await restoreStrip([tabItem(addTask("epic-a").ref)], null);
    window.history.replaceState(
      {
        // The router keeps the state of an entry only under its own key.
        __TSR_key: "kept",
        __TSR_index: 0,
        retiredLayout: true,
        retiredHostTab: "worktrees",
      },
      "",
      "/settings/appearance",
    );
    openRouter(browserHistory());
    await sectionIsOpen("Layout presets");

    expect(window.history.state).toMatchObject({ retiredHostTab: "worktrees" });
    expect(window.history.state).not.toHaveProperty("retiredLayout");
  });

  it("follows the phone's page into the modal when the window widens", async () => {
    setWindowWidth(PHONE_WIDTH);
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref)], null);
    const router = openRouter(savedHistoryAt([task.path, "/settings/layout"]));
    await sectionIsOpen("Layout presets");

    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(task.path);
      expect(settingsModal().active?.kind).toBe("settings");
    });

    await sectionIsOpen("Layout presets");
  });
});

describe("a landing whose navigation another one replaces", () => {
  it.each([
    { asks: [null], shows: "Theme", width: DESKTOP_WIDTH, held: true },
    {
      asks: [null, "composer"],
      shows: "Theme",
      width: DESKTOP_WIDTH,
      held: true,
    },
    // Already there, by the retired link's landing: a refusal of its own
    // request is the only thing that takes a landing back.
    {
      asks: [null],
      shows: "Layout presets",
      width: DESKTOP_WIDTH,
      held: true,
    },
    { asks: [null], shows: "Theme", width: PHONE_WIDTH, held: false },
  ] as const)(
    "leaves the page behind the task on $shows (asked for $asks, held as a tab: $held)",
    async ({ asks, shows, width, held }) => {
      setWindowWidth(width);
      const first = addTask("epic-a");
      const second = addTask("epic-b");
      await restoreStrip(
        [tabItem(first.ref), tabItem(second.ref), tabItem(SETTINGS_REF)],
        {
          lastPath:
            shows === "Theme" ? "/settings/appearance" : "/settings/layout",
          heldAsTab: held,
        },
      );
      const router = openRouter(historyAt([first.path]));
      await waitFor(() => expect(shell.modal).not.toBeNull());
      const openSettingsTab = (): void => {
        activateTabIntent(
          router.navigate,
          resolveSettingsTabIntent({ subSection: null, resetToGeneral: false }),
          undefined,
        );
      };
      act(openSettingsTab);
      await sectionIsOpen(shows);
      act(() => router.history.back());
      await pageIsGone();

      await replaceBeforeItLoads(
        router,
        () => {
          for (const area of asks) act(() => void navigateToLayoutArea(area));
        },
        { epicId: "epic-b", tabId: second.ref.id },
      );
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(second.path);
        expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      });

      act(openSettingsTab);
      await sectionIsOpen(shows);
    },
  );
});
