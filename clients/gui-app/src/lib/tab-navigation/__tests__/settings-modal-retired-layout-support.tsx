/**
 * Everything that can still name the retired Layout page opens Appearance on
 * Layout presets, once: a link, the modal's saved section, and a
 * saved Settings tab, whether it owns the route or sits beside a task. The
 * real tab host draws the page, so a tab the app leaves stays mounted.
 */
import "@/components/settings/__tests__/appearance-empty-sections-test-mock";
import { waitForRouterIdle } from "@/__tests__/wait-for-router-idle";
import {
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
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  existingEpicTabIntent,
} from "@/lib/tab-navigation";
import { Route as LayoutRoute } from "@/routes/settings.layout";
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

vi.mock("@/components/epic-tabs/epic-surface", () => ({
  EpicSurface: () => <div data-testid="task" />,
}));

export const shell: { modal: SystemTabModalApi | null } = { modal: null };

const browserHistories: Array<RouterHistory> = [];

/** The page's own history, whose `pushState` and `replaceState` it patches. */
export function browserHistory(): RouterHistory {
  const history = createBrowserHistory();
  browserHistories.push(history);
  return history;
}

/** Takes the app down, as a reload or the end of a case does. */
export function closeApp(): void {
  cleanup();
  for (const history of browserHistories.splice(0)) history.destroy();
}

/** What a page route waits on before it commits. */
const pageLoad: { until: Promise<void> | null } = { until: null };

/** Starts the app at `history`, with nothing read yet, as a launch does. */
export function openRouter(history: RouterHistory) {
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: function Shell(): ReactNode {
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
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/task/$epicId/$tabId",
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

export function historyAt(entries: ReadonlyArray<string>): RouterHistory {
  return createMemoryHistory({
    initialEntries: [...entries],
    initialIndex: entries.length - 1,
  });
}

/** The desktop app's: it can step back to where the page was opened from. */
export function savedHistoryAt(entries: ReadonlyArray<string>): RouterHistory {
  const windowId = "retired-layout";
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${windowId}`,
    JSON.stringify({ entries, index: entries.length - 1 }),
  );
  return createPersistentMemoryHistory(null, windowId);
}

/** Runs `open`, and goes to a task before the Settings page it opens commits. */
export async function replaceBeforeItLoads(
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
    await waitForRouterIdle(router);
  });
  pageLoad.until = null;
}

export function settingsModal(): SystemTabModalApi {
  if (shell.modal === null) throw new Error("the shell is not mounted");
  return shell.modal;
}

export const SETTINGS_REF = { kind: "settings", id: "settings" } as const;

export function tabItem(
  ref: Extract<StripItem, { kind: "tab" }>["ref"],
): StripItem {
  return { kind: "tab", id: tabItemId(ref), ref };
}

/** The strip as this device saved it, read back by the store's own hydration. */
export async function restoreStrip(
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

export async function restoreModalSection(section: string): Promise<void> {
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

export async function sectionIsOpen(name: string): Promise<void> {
  await waitFor(() => {
    expect(openAppearanceSection()).toBe(name);
  });
}

export async function pageIsGone(): Promise<void> {
  await waitFor(() => {
    expect(openAppearanceSection()).toBeNull();
  });
}

export function expectAppearanceRowHighlighted(): void {
  expect(screen.queryByTestId("settings-sidebar-item-layout")).toBeNull();
  expect(
    screen.getByTestId("settings-sidebar-item-appearance").className,
  ).toContain("bg-accent text-accent-foreground");
}

export const OPEN_APPEARANCE = {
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
