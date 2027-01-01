import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
/**
 * The Rules editor's unsaved text across the SYSTEM-TAB MODAL's real shell
 * (`SystemTabModalHost`): the modal flipping to non-modal while the theme
 * editor is up (Radix remounts its content), tab eviction and reconstruction
 * of the phone's Settings tab, and the frame where "Settings open" reads
 * false. Each path is named by its id (H4).
 *
 * Drivers that are not real UI, and why:
 *  - section changes use the modal api's `setSection` (the real store action
 *    the rail's rows call), because the rail's row labels are not this
 *    suite's subject;
 *  - a Settings STRIP TAB is hosted by `TabStandIn` below, because
 *    `TopLevelTabHost` is too heavy. The stand-in does what its MRU does for
 *    the settings tab: it renders `<SettingsSurface lastPath={…}/>` while
 *    `useTabsStore` has `systemTabs.settings !== null` and it has not been
 *    evicted. Eviction is the test-controlled `tabHost.evicted` flag;
 */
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
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRulesEditForTests } from "@/components/settings/panels/permissions/rules-edit-store";
import type { AutoPolicyGetResponse } from "@traycer/protocol/host/auto-mode/contracts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { SystemTabModalHost } from "@/components/layout/dialogs/system-tab-modal-host";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  EMPTY_AUTO_POLICY_SECTIONS,
  joinAutoPolicySections,
} from "@/components/settings/panels/auto-policy-document";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { ThemeEditorHost } from "@/components/settings/themes/theme-editor-host";
import { ThemeProvider } from "@/providers/theme-provider";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";

import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";

vi.mock("@/hooks/runner/use-desktop-zoom-bridge", () => ({
  useDesktopZoomBridge: () => null,
}));
const phoneViewport = vi.hoisted(() => ({ current: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: (): boolean => phoneViewport.current,
  isMobileViewport: (): boolean => phoneViewport.current,
}));
vi.mock("@/components/epics/history-modal-content", () => ({
  HistoryModalContent: () => <div data-testid="history-body" />,
}));

// ---- permissions boundary, as in settings-permissions-continuity ----------

vi.mock("@/components/settings/host-scope/use-host-scope", () => {
  const useHostScope = () =>
    hostScopeFixture({ status: "following", hostId: "host-a" });
  return {
    useHostScope,
    useHostScopeFor: useHostScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    usePersonalHostScope: useHostScope,
  };
});
vi.mock(
  "@/components/settings/host-scope/use-scoped-host-binding",
  async () => {
    const { scopedHostBindingFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      useScopedHostBinding: (scope: HostScope) =>
        scopedHostBindingFixture(scope),
    };
  },
);
vi.mock("@/hooks/host/use-host-capability-probe", () => ({
  useHostCapabilityProbe: (): void => undefined,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: (): string => "viewer-a",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
  useHostSupportsMethod: () => true,
}));

const policy = vi.hoisted(
  (): { current: AutoPolicyGetResponse | undefined } => ({
    current: undefined,
  }),
);
vi.mock("@/hooks/auto-mode/use-auto-policy-query", () => ({
  useAutoPolicyQuery: () => ({
    isEnabled: true,
    data: policy.current,
    isError: false,
    refetch: (): Promise<{ readonly isError: boolean }> =>
      Promise.resolve({ isError: false }),
  }),
}));
vi.mock("@/hooks/auto-mode/use-auto-policy-set-mutation", () => ({
  useAutoPolicySetMutation: () => ({
    mutate: (): void => undefined,
    isPending: false,
  }),
}));
vi.mock("@/components/settings/panels/permissions/judge-tab", () => ({
  JudgeTab: (): ReactNode => <div data-testid="judge-body" />,
}));
vi.mock("@/components/settings/panels/permissions/activity-tab", () => ({
  ActivityTab: (): ReactNode => <div data-testid="activity-body" />,
}));
// Permissions' Browser agent access region reads its host through the real
// binding, which the scoped-binding fixture does not carry. The region has its
// own suite (`browser-agent-access-group.test.tsx`).
vi.mock("@/components/settings/panels/browser-agent-access-group", () => ({
  BrowserAgentAccessGroup: (): ReactNode => (
    <div data-testid="browser-agent-access-probe" />
  ),
}));

// ---- shell: real modal host, stand-in strip tab ---------------------------

const modalProbe: { current: SystemTabModalApi | null } = { current: null };
function ModalProbe(): ReactNode {
  const api = useSystemTabModalController();
  useEffect(() => {
    modalProbe.current = api;
  }, [api]);
  return null;
}

/** The test-controlled half of the tab host: has the MRU evicted the body? */
const tabHost: { evicted: boolean; listeners: Set<() => void> } = {
  evicted: false,
  listeners: new Set(),
};

function setEvicted(evicted: boolean): void {
  tabHost.evicted = evicted;
  for (const listener of [...tabHost.listeners]) listener();
}

function subscribeTabHost(listener: () => void): () => void {
  tabHost.listeners.add(listener);
  return () => {
    tabHost.listeners.delete(listener);
  };
}

function readEvicted(): boolean {
  return tabHost.evicted;
}

/**
 * Stands in for `TopLevelTabHost`'s MRU for the settings tab: the surface is
 * mounted while the tab exists and is not evicted, and unmounted otherwise
 * (the tab stays in the store when evicted).
 */
function TabStandIn(): ReactNode {
  const settingsTab = useTabsStore((state) => state.systemTabs.settings);
  const evicted = useSyncExternalStore(subscribeTabHost, readEvicted);
  if (settingsTab === null || evicted) return null;
  return (
    <div data-testid="settings-tab-standin">
      <SettingsSurface lastPath={settingsTab.lastPath} />
    </div>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <ModalProbe />
        <SystemTabModalHost />
        <TabStandIn />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="underlay" />,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return router;
}

function resetStores(): void {
  window.localStorage.clear();
  modalProbe.current = null;
  setEvicted(false);
  useSettingsSectionStore.setState({ section: null });
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useSettingsStore.setState({ theme: "light", themePreset: "neutral" });
  useThemeLibraryStore.setState({
    version: 2,
    themes: [],
    selected: { light: null, dark: null },
    draft: null,
    error: null,
  });
  useSettingsHostScopeStore.getState().reset();
  phoneViewport.current = false;
  // host-a's own Permissions page, through its Local row: Personal waits on
  // the window host's environment status, which this harness never answers.
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: "host-a", hostName: "host-a" },
  });
  useSettingsSearchStore.setState({ pendingReveal: null });
  resetSettingsOpenIntentForTests();
  resetRulesEditForTests();
}

// ---- helpers --------------------------------------------------------------

const STORED_ALLOW = "- Run the linter";
const TYPED = "typed edit";
const DRAFTED = "drafted rule";

function renderShell() {
  const router = buildRouter();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ThemeProvider>
          <HostRuntimeTestProvider>
            <RouterProvider router={router} />
          </HostRuntimeTestProvider>
          <ThemeEditorHost />
        </ThemeProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return router;
}

function modalApi(): SystemTabModalApi {
  const api = modalProbe.current;
  if (api === null) throw new Error("modal api not published");
  return api;
}

async function openSettingsModal(section: "permissions" | "appearance") {
  await waitFor(() => expect(modalProbe.current).not.toBeNull());
  act(() => {
    modalApi().openSettings({
      section,
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });
  await screen.findByRole("dialog", { name: "Settings" });
}

function allowField(): HTMLTextAreaElement {
  const element = screen.getByTestId("auto-policy-input-allow");
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error("auto-policy-input-allow is not a textarea");
  }
  return element;
}

async function openRules(): Promise<void> {
  const user = userEvent.setup();
  await user.click(await screen.findByTestId("permissions-tab-rules"));
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

async function typeAndDeliverDraft(): Promise<void> {
  await openRules();
  fireEvent.change(allowField(), { target: { value: TYPED } });
  act(() => {
    armSettingsOpenIntent({
      section: "permissions",
      tab: "rules",
      draft: { section: "allow", text: DRAFTED },
      hostId: null,
      resetToGeneral: false,
    });
  });
  expect(allowField().value).toContain(TYPED);
  expect(allowField().value).toContain(DRAFTED);
}

function expectEditKeptOnce(): void {
  const value = allowField().value;
  expect(occurrences(value, TYPED)).toBe(1);
  expect(occurrences(value, DRAFTED)).toBe(1);
}

function expectRecordOnly(): void {
  expect(allowField().value).toBe(STORED_ALLOW);
}

function settingsDialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Settings" });
}

async function goToSection(
  section: "permissions" | "appearance",
): Promise<void> {
  act(() => {
    modalApi().setSection(section);
  });
  await screen.findByRole("dialog", { name: "Settings" });
}

async function openThemeEditorThenCancel(): Promise<void> {
  const user = userEvent.setup();
  await user.click(
    within(settingsDialog()).getByRole("button", { name: "Create theme" }),
  );
  // ThemeEditorHost loads the panel's module when a draft opens, and renders
  // nothing until then. Loading it cold can outlast findBy's default wait, so
  // await that load itself and look for the dialog afterwards.
  await act(async () => {
    await import("@/components/settings/themes/theme-editor-panel");
  });
  const editor = await screen.findByRole("dialog", { name: "Theme editor" });
  await user.click(
    within(editor).getByRole("button", { name: "Cancel theme editing" }),
  );
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Theme editor" })).toBeNull();
  });
}

describe("Rules edit through the system-tab modal shell", () => {
  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    policy.current = {
      body: joinAutoPolicySections({
        ...EMPTY_AUTO_POLICY_SECTIONS,
        allow: STORED_ALLOW,
      }),
      updatedAt: "2026-09-10T00:00:00.000Z",
      source: "account",
      readState: "fresh",
    };
    resetStores();
  });

  afterEach(() => {
    cleanup();
    __resetTabNavigationControllerForTesting();
    document.body.style.pointerEvents = "";
    resetStores();
  });

  it("H4 modal remount: Rules -> Appearance -> Create theme -> cancel -> Rules keeps the edit once each", async () => {
    renderShell();
    await openSettingsModal("permissions");
    await typeAndDeliverDraft();

    await goToSection("appearance");
    // Editing a theme flips the Dialog to non-modal, and Radix remounts its
    // content on that change.
    await openThemeEditorThenCancel();
    await goToSection("permissions");
    await openRules();

    expectEditKeptOnce();
  });

  it("H4 close: the real close button, then reopen, shows only the record", async () => {
    const user = userEvent.setup();
    renderShell();
    await openSettingsModal("permissions");
    await typeAndDeliverDraft();

    await user.click(screen.getByTestId("system-tab-modal-close-settings"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    });
    await openSettingsModal("permissions");
    await openRules();

    expectRecordOnly();
  });

  it("H4 history: Settings -> History -> Settings resets the edit", async () => {
    renderShell();
    await openSettingsModal("permissions");
    await typeAndDeliverDraft();

    act(() => {
      modalApi().openHistory();
    });
    await screen.findByRole("dialog", { name: "History" });
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    await openSettingsModal("permissions");
    await openRules();

    expectRecordOnly();
  });

  it("H4 eviction: an evicted then reconstructed settings tab keeps the edit once each", async () => {
    // The stand-in tab is the Settings page's lifetime, not a viewport's: a
    // wide window that has hydrated drops a held Settings tab, so these two
    // run before this window's tabs hydrate.
    __resetTabNavigationHydrationForTesting();
    // The tab exists in the store; the surface is mounted by the stand-in.
    // Eviction unmounts the surface with the tab still in the store, and
    // reconstruction remounts it.
    renderShell();
    act(() => {
      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/permissions",
      });
    });
    await screen.findByTestId("settings-tab-standin");
    await typeAndDeliverDraft();

    act(() => {
      setEvicted(true);
    });
    expect(screen.queryByTestId("settings-tab-standin")).toBeNull();
    expect(useTabsStore.getState().systemTabs.settings).not.toBeNull();
    act(() => {
      setEvicted(false);
    });
    await screen.findByTestId("settings-tab-standin");
    await openRules();

    expectEditKeptOnce();
  });

  it("H4 tab close: closeSystemTab('settings') then reopen shows only the record", async () => {
    // The stand-in tab is the Settings page's lifetime, not a viewport's: a
    // wide window that has hydrated drops a held Settings tab, so these two
    // run before this window's tabs hydrate.
    __resetTabNavigationHydrationForTesting();
    // Driven through the real store action `closeSystemTab`, the one the
    // strip's close button calls.
    renderShell();
    act(() => {
      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/permissions",
      });
    });
    await screen.findByTestId("settings-tab-standin");
    await typeAndDeliverDraft();

    act(() => {
      useTabsStore.getState().closeSystemTab("settings");
    });
    expect(screen.queryByTestId("settings-tab-standin")).toBeNull();
    act(() => {
      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/permissions",
      });
    });
    await screen.findByTestId("settings-tab-standin");
    await openRules();

    expectRecordOnly();
  });

  it("keeps the editor on A when the Settings tab body is evicted", async () => {
    __resetTabNavigationHydrationForTesting();
    renderShell();
    act(() => {
      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/permissions",
      });
      useTabsStore.setState((state) => {
        const settings = state.systemTabs.settings;
        if (settings === null) throw new Error("Expected open Settings tab");
        return {
          systemTabs: {
            ...state.systemTabs,
            settings: { ...settings, openedAsTab: true },
          },
        };
      });
    });
    await screen.findByTestId("settings-tab-standin");
    act(() =>
      useSettingsHostScopeStore
        .getState()
        .editHost("personal", { hostId: "host-a", name: "A" }),
    );
    await act(() => Promise.resolve(setEvicted(true)));
    expect(screen.queryByTestId("settings-tab-standin")).toBeNull();
    act(() => setEvicted(false));
    await screen.findByTestId("settings-tab-standin");
    expect(useSettingsHostScopeStore.getState().editing).toBe("personal");
  });
  it("keeps the phone editor through the section list and clears it on leaving the route with its pane retained", async () => {
    __resetTabNavigationHydrationForTesting();
    phoneViewport.current = true;
    const router = renderShell();
    await screen.findByTestId("underlay");
    await act(async () => {
      await router.navigate({ to: "/settings/permissions" });
    });
    act(() => {
      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/permissions",
      });
    });
    await screen.findByTestId("settings-tab-standin");
    act(() =>
      useSettingsHostScopeStore
        .getState()
        .editHost("personal", { hostId: "host-a", name: "A" }),
    );
    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    expect(useSettingsHostScopeStore.getState().editing).toBe("personal");
    await act(async () => {
      await router.navigate({ to: "/settings/permissions" });
    });
    expect(useSettingsHostScopeStore.getState().editing).toBe("personal");
    await act(async () => {
      await router.navigate({ to: "/" });
    });
    expect(screen.getByTestId("settings-tab-standin")).toBeTruthy();
    expect(useSettingsHostScopeStore.getState().editing).toBeNull();
  });
});
