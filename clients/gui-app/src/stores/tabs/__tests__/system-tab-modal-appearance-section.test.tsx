/**
 * Customization keeps its open section when Settings changes shape
 * (opened as a tab, a refused open, a phone page widening into the modal) and
 * across a trip to the layout editor. The promotion suite stubs the panel, so
 * the real page is mounted here.
 */
import "@/components/settings/__tests__/appearance-empty-sections-test-mock";
import {
  openTaskTab,
  resetSettingsPage,
  restoreSettingsPage,
} from "@/components/settings/__tests__/settings-page-test-mocks";
import {
  letLandingsEnd,
  openAppearanceSection,
} from "@/components/settings/__tests__/settings-surface-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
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
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import { LayoutEditor } from "@/components/layout-editor/layout-editor";
import { SettingsSurface } from "@/components/settings/settings-surface";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  settingsTabIntent,
} from "@/lib/tab-navigation";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemModalPromotion,
  useSystemPageBecomesModal,
  useSystemTabModalActions,
  useSystemTabModalController,
  type SystemTabModalActions,
} from "@/stores/tabs/use-system-tab-modal";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import { loadSettingsCode } from "@/components/settings/__tests__/settings-code-fixture";

// The inspector's waiting-task count reads a notification feed off a host.
vi.mock(
  "@/stores/notifications/merged-notifications",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/stores/notifications/merged-notifications")
    >()),
    useBlockingAttentionCount: () => 0,
  }),
);

const held: { actions: SystemTabModalActions | null } = { actions: null };

const COMPOSER = { kind: "area", area: "composer" } as const;

function Shell(): ReactNode {
  const router = useRouter();
  const modal = useSystemTabModalController();
  const promote = useSystemModalPromotion(modal.active);
  useSystemPageBecomesModal();
  const actions = useSystemTabModalActions();
  useEffect(() => {
    held.actions = actions;
  }, [actions]);
  useEffect(() => {
    setSystemTabModalApi(modal);
    return () => setSystemTabModalApi(null);
  }, [modal]);
  const onSettings = useRouterState({
    select: (state) => state.location.pathname.startsWith("/settings"),
  });
  const modalOpen = modal.active !== null;
  return (
    <>
      <TabNavigationRouteBridge />
      <DialogPrimitive.Root
        open={modalOpen}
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
      {onSettings && !modalOpen ? <SettingsSurface lastPath={null} /> : null}
      {onSettings ? null : <Outlet />}
      <LayoutEditor column={null} />
      <button
        type="button"
        data-testid="supersede-navigation"
        onClick={() => {
          activateTabIntent(
            router.navigate,
            settingsTabIntent("appearance"),
            undefined,
          );
        }}
      >
        Supersede
      </button>
    </>
  );
}

function buildRouter(initialEntries: ReadonlyArray<string>) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: Shell,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const appearanceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/appearance",
    component: () => null,
  });
  const sampleRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/sample-workspace",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, appearanceRoute, sampleRoute]),
    history: createMemoryHistory({
      initialEntries: [...initialEntries],
      initialIndex: initialEntries.length - 1,
    }),
  });
}

function renderAt(entries: ReadonlyArray<string>): {
  readonly search: () => { readonly settingsOverlay?: boolean };
  readonly pathname: () => string;
} {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = buildRouter(entries);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    search: () => router.state.location.search,
    pathname: () => router.state.location.pathname,
  };
}

async function sectionIsOpen(name: string): Promise<void> {
  await waitFor(() => {
    expect(openAppearanceSection()).toBe(name);
  });
}

async function inspectorPanel(): Promise<HTMLElement> {
  return waitFor(() => {
    const panel = document.querySelector("[data-layout-inspector]");
    if (!(panel instanceof HTMLElement)) throw new Error("no inspector");
    return panel;
  });
}

async function modalIsUp(up: boolean): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector('[role="dialog"]') !== null).toBe(up);
  });
}

async function landComposer(pending: boolean): Promise<void> {
  if (!pending) letLandingsEnd();
  act(() => {
    useSettingsSearchStore.getState().requestPlace("appearance", COMPOSER);
  });
  await sectionIsOpen("Composer");
  if (pending) {
    expect(useSettingsSearchStore.getState().pendingReveal).not.toBeNull();
    return;
  }
  await waitFor(() => {
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });
}

function openAppearance(): void {
  const actions = held.actions;
  if (actions === null) throw new Error("settings actions are not mounted");
  actions.openSettings({
    section: "appearance",
    resetToGeneral: false,
    tab: null,
    draft: null,
    hostId: null,
  });
}

beforeEach(() => {
  resetSettingsPage();
  setSystemModalsAvailable(true);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  __resetTabNavigationControllerForTesting();
  held.actions = null;
});

afterEach(() => {
  cleanup();
  restoreSettingsPage();
  setSystemModalsAvailable(false);
  vi.restoreAllMocks();
});

// What the cases read straight after an opening is loaded before them.
await loadSettingsCode();

describe("Composer across a change of Settings shape", () => {
  it.each([
    ["open as tab", false],
    ["open as tab", true],
    ["refused open as tab", false],
    ["refused open as tab", true],
    ["phone page widening", false],
    ["phone page widening", true],
  ] as const)(
    "still shows Composer after %s (landing pending: %s)",
    async (gesture, pending) => {
      const epicPath = openTaskTab();
      const phone = gesture === "phone page widening";
      if (phone) setWindowWidth(PHONE_WIDTH);
      const router = renderAt(
        phone ? [epicPath, "/settings/appearance"] : [epicPath],
      );
      if (phone) {
        await sectionIsOpen("Theme");
      } else {
        await waitFor(() => expect(held.actions).not.toBeNull());
        act(() => {
          openAppearance();
        });
        await modalIsUp(true);
      }
      await landComposer(pending);

      if (gesture === "open as tab") {
        fireEvent.click(screen.getByLabelText("Open Settings as a tab"));
        await modalIsUp(false);
      } else if (gesture === "refused open as tab") {
        // Hold hydration so the promotion stays queued. The next intent
        // replaces it, and that refusal reopens the modal.
        __resetTabNavigationHydrationForTesting();
        fireEvent.click(screen.getByLabelText("Open Settings as a tab"));
        await waitFor(() => {
          expect(router.search()).not.toHaveProperty("settingsOverlay");
        });
        fireEvent.click(screen.getByTestId("supersede-navigation"));
        await modalIsUp(true);
      } else {
        act(() => {
          setWindowWidth(DESKTOP_WIDTH);
          window.dispatchEvent(new Event("resize"));
        });
        await modalIsUp(true);
      }

      await sectionIsOpen("Composer");
      expect(useAppearancePageStore.getState().handoffPending).toBe(false);
    },
  );

  it("shows Theme after a real close and the next open", async () => {
    letLandingsEnd();
    renderAt([openTaskTab()]);
    await waitFor(() => expect(held.actions).not.toBeNull());
    act(() => {
      openAppearance();
    });
    await modalIsUp(true);
    await landComposer(false);
    fireEvent.click(screen.getByTestId("system-tab-modal-close-settings"));
    await modalIsUp(false);
    act(() => {
      openAppearance();
    });
    await modalIsUp(true);
    await sectionIsOpen("Theme");
  });
});

describe("Sidebar across a trip to the layout editor", () => {
  it.each([
    { exit: "Done", returnsTo: "Sidebar" },
    { exit: "Open Layout settings", returnsTo: "Composer" },
  ])(
    "returns to $returnsTo on $exit, after Composer in the inspector",
    async ({ exit, returnsTo }) => {
      const user = userEvent.setup();
      letLandingsEnd();
      const router = renderAt([openTaskTab()]);
      await waitFor(() => expect(held.actions).not.toBeNull());
      act(() => {
        openAppearance();
      });
      await modalIsUp(true);
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Layout" }));
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Sidebar" }));
      await sectionIsOpen("Sidebar");

      await user.click(
        screen.getByRole("button", { name: "Customize layout" }),
      );
      await modalIsUp(false);
      const inspector = within(await inspectorPanel());
      expect(router.pathname()).toBe("/sample-workspace");
      expect(useLayoutEditorStore.getState().area).toBe("sidebar");
      await user.click(
        inspector.getByRole("button", { name: /^All settings/ }),
      );
      await user.click(inspector.getByRole("button", { name: /^Composer/ }));

      if (exit === "Done") {
        await user.click(inspector.getByRole("button", { name: "Done" }));
      } else {
        await user.click(
          inspector.getByRole("button", { name: "Inspector options" }),
        );
        await user.click(await screen.findByRole("menuitem", { name: exit }));
      }

      await modalIsUp(true);
      await sectionIsOpen(returnsTo);
      expect(useLayoutEditorStore.getState().session).toBeNull();
    },
  );
});
