import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import {
  SettingsSidebar,
  type SettingsSidebarVariant,
} from "@/components/settings/settings-sidebar";
import {
  SETTINGS_SECTION_GROUPS,
  SETTINGS_SECTIONS,
  type SettingsSectionGroupId,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { setMobileApp } from "@/lib/mobile-app";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  return testingRender(ui, { wrapper: Wrapper });
}

// The sidebar's host group is headed by the one host switcher, which composes
// several host-runtime hooks. This suite is about NAVIGATION, so it mocks at
// the scope boundary rather than standing up a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: { client: null },
}));
const globalScopeOverrides = vi.hoisted(
  (): { current: Record<string, unknown> } => ({
    current: { client: null },
  }),
);
const soundtrackOfferedMock = vi.hoisted(() => ({ value: false }));

vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => soundtrackOfferedMock.value,
}));

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
  const useHostScopeFor = () => hostScopeFixture(globalScopeOverrides.current);
  return {
    useHostScope,
    useHostScopeFor,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    usePersonalHostScope: useHostScope,
  };
});

// The Environment dropdown reads each registered computer's
// `environment.status` and negotiated version, and the footer's Sandboxes link
// reads the environment list: all `useQuery`s, and this suite mounts no query
// client. "No host has answered" is the honest empty answer; the picker's own
// rows are covered by environment-picker.test.tsx.
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentAnswers: () => new Map(),
  useRegisteredHostEnvironmentStatuses: () => ({
    statuses: new Map(),
    failedHostIds: new Set(),
  }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => new Map(),
}));
// The picker's Personal row reads the hosts running Personal from one hook;
// these suites are about the sidebar around it.
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      retry: () => undefined,
    }),
    // The Hosts row's count reads this. The module mock replaces the whole
    // module, so a missing export throws and the error boundary replaces
    // the rail. "loading" draws no count, which is what these cases assert.
    useHostsRunningConfiguration: () => ({
      hosts: [],
      state: "loading",
      retry: () => undefined,
    }),
    useHostsRunningConfigurationRead: () => ({
      membership: {
        hosts: [],
        state: "loading",
        retry: () => undefined,
      },
      listEntryHash: null,
      refusalIdentity: null,
      refusalCount: 0,
    }),
  }),
);
const teamList = vi.hoisted(() => ({
  role: "admin" as "admin" | "editor" | "viewer" | null,
  success: true,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isEnabled: true,
    isSuccess: teamList.success,
    data: {
      environments: [
        {
          environmentId: "env-team",
          ownerKind: "organization",
          effectiveRole: teamList.role,
        },
        {
          environmentId: "env-other",
          ownerKind: "organization",
          effectiveRole: "admin",
        },
      ],
    },
  }),
}));
vi.mock("@/components/settings/move-sheet", () => ({
  MoveSheet: () => null,
}));
// The Team rows and the trigger's team label read the environment list
// through the window's host client, and this suite mounts no host runtime.
// The rows have their own suite; a Personal pick names no team.
vi.mock("@/components/settings/environment/team-pick-label", () => ({
  usePickedTeamLabel: () => null,
  useInvitedTeamName: () => null,
}));
// The Skills entry's count reads the skill store on the person's sign-in,
// which this suite does not mount.
vi.mock("@/components/settings/skill-store/skills-sidebar-count", () => ({
  SkillsSidebarCount: () => null,
}));
// The Guide group leaves the rail once every Getting started step is done;
// the real answer reads several `useQuery`s and this suite mounts no query
// client. Not done by default, as for a new account.
const guideComplete = vi.hoisted(() => ({ current: false }));
vi.mock("@/components/onboarding/getting-started-checklist", () => ({
  useGettingStartedGuideIsComplete: () => guideComplete.current,
}));

vi.mock("@/components/settings/host-scope/add-host-dialog", () => ({
  AddHostDialog: () => null,
}));

// The sidebar now opts into the liveness poll directly (see
// `useRegisteredHostsPollLiveness` in `settings-sidebar.tsx`). This suite
// mocks `useHostScope` wholesale; the liveness poll is irrelevant to navigation.
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
}));

// Same reasoning, one hook later: the picker now resolves each row's update
// badge through `useFleetUpdateViews`, which owns a `useQuery` for the fleet
// sweep. Stubbed to the "nothing observed" answer — which is also the
// honest production answer for a fleet with no borrowable sessions, so the
// rows this suite asserts on render exactly as they would there.
//
// The badge's OWN behaviour is covered where it belongs (the host-option row
// and per-host isolation suites); stubbing it here keeps a navigation test from
// silently becoming a fleet-polling test.
// Returns the SHARED constant rather than a literal spelled out here. A mock
// factory is not type-checked against the module it replaces, so a hand-written
// view silently loses any field added later — and `undefined` is not `null`, so
// the row's badge would have read "last seen undefined" on every host while
// this navigation suite went on passing. The whole point of exporting
// `UNKNOWN_FLEET_UPDATE_VIEW` is that no caller, test or otherwise, writes one
// of these by hand.
// The environment label resolver is a per-host query hook (Tracy Bots);
// mocked here because the label is not what this suite tests.
vi.mock("@/hooks/environment/use-host-environment-labels", () => ({
  useHostEnvironmentLabelResolver: () => () => null,
}));
vi.mock("@/hooks/host/use-fleet-update-views", async () => {
  const { UNKNOWN_FLEET_UPDATE_VIEW } =
    await import("@/lib/host/fleet-update/fleet-update-view");
  return { useFleetUpdateViews: () => () => UNKNOWN_FLEET_UPDATE_VIEW };
});

// The host picker's balance banner reads the sandbox list through a
// `useQuery`, which needs a query client this navigation suite deliberately
// does not mount. It is irrelevant to navigation (it renders nothing for an
// account with no sandboxes), and has its own suite.
vi.mock("@/components/hosts/sandbox-balance-banner", () => ({
  SandboxBalanceBanner: () => null,
}));

// The deployment offers Automations and no row exists yet: the one state the
// sidebar once drew an Automations / Start entry for.
vi.mock("@/hooks/sandboxes/use-sandbox-automation-query", () => ({
  useSandboxAutomation: () => ({ data: { available: true, sandbox: null } }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-automation-open-mutation", () => ({
  useSandboxAutomationOpen: () => ({ isPending: false, mutate: vi.fn() }),
}));

// The Secrets and GitHub entry renders only with a runner host (it needs the
// platform origin), and the existing cases in this suite have none. The
// default stays `null` so they are unaffected; the sandbox cases below set it.
// `browserView` is read by the sidebar too, and stays absent.
interface RunnerHostStub {
  readonly signInUrl: string;
  readonly browserView: null;
}
const runnerHostStub = vi.hoisted(() => ({
  current: null as RunnerHostStub | null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => runnerHostStub.current,
}));

const openLinkMock = vi.hoisted(() => ({
  open: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLinkMock.open,
}));

function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <SettingsSidebar
        mode={{ kind: "route", activeSection: "general" }}
        variant="rail"
      />
    ),
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => <div data-testid="settings-body" />,
  });
  const routeTree = rootRoute.addChildren([settingsRoute]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

afterEach(() => {
  soundtrackOfferedMock.value = false;
});

describe("<SettingsSidebar /> leader hints", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    // The settings section leader now gates on the actual focused ref, so seed
    // the Settings tab as the focused layout item (the real on-/settings state).
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      stripOrder: [],
      systemTabs: { history: null, settings: null },
    });
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings/general",
    });
    useOnboardingStore.setState({
      completedAt: null,
      setupProgress: { agents: -1, appearance: -1, cookies: -1 },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    scopeOverrides.current = { client: null };
    setMobileApp(false);
    guideComplete.current = false;
  });

  // Chord capture is keyboard-only, so the installed mobile app does not offer
  // the section at all - and the rail is what offers it.
  it("omits the Keybindings entry in the installed mobile app", async () => {
    setMobileApp(true);
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Keybindings" })).toBeNull();
  });

  // The panel is the DISPLAY end of a pairing whose scanner end is the mobile
  // app itself, so that build does not offer it either.
  it("omits the Link mobile app entry in the installed mobile app", async () => {
    setMobileApp(true);
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Link mobile app" })).toBeNull();
    // Its Account-group sibling stays, so what is asserted is one row's
    // absence rather than a group that failed to render.
    expect(screen.getByRole("link", { name: "Sessions" })).toBeDefined();
  });

  it("renders the Link mobile app entry on other builds", async () => {
    setMobileApp(false);
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(
      await screen.findByRole("link", { name: "Link mobile app" }),
    ).toBeDefined();
  });

  it("renders the Keybindings entry on other builds", async () => {
    setMobileApp(false);
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(
      await screen.findByRole("link", { name: "Keybindings" }),
    ).toBeDefined();
  });

  // Application Diagnostics needs a desktop bridge. Host Diagnostics is a tab
  // of Hosts, not a sidebar row, so the rail has no "Diagnostics" link here.
  it("omits the Application Diagnostics entry in the installed mobile app", async () => {
    setMobileApp(true);
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryAllByRole("link", { name: "Diagnostics" })).toHaveLength(
      0,
    );
  });

  it("renders the Application Diagnostics entry on other builds", async () => {
    setMobileApp(false);
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    const diagnostics = screen.getAllByRole("link", { name: "Diagnostics" });
    expect(diagnostics.map((link) => link.getAttribute("href"))).toEqual([
      "/settings/app-diagnostics",
    ]);
  });

  // Personal's rail calls the page Hosts. The id and route stay `host`.
  // A Local pick relabels the same row "Host".
  it("renders the Hosts entry and not the legacy Service entry", async () => {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(await screen.findByRole("link", { name: "Hosts" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Service" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Overview" })).toBeNull();
  });

  it("Hosts entry links to /settings/host", async () => {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    const link = await screen.findByRole<HTMLAnchorElement>("link", {
      name: "Hosts",
    });
    expect(link.getAttribute("href")).toBe("/settings/host");
  });

  it("Sessions entry links to the compatibility /settings/devices route", async () => {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    const link = await screen.findByRole("link", { name: "Sessions" });
    expect(link.getAttribute("href")).toBe("/settings/devices");
  });

  it("SETTINGS_SECTIONS does not contain the legacy Service id", () => {
    const ids = SETTINGS_SECTIONS.map((section) => section.id);
    expect(ids).toContain("host");
    expect(ids).not.toContain("service");
  });

  it("labels the agents section Agents; the id stays the compatibility identifier", () => {
    const section = SETTINGS_SECTIONS.find(({ id }) => id === "agents");
    expect(section?.label).toBe("Agents");
  });

  it("labels application sounds and alerts apart", () => {
    const sounds = SETTINGS_SECTIONS.find(
      (section) => section.id === "app-notifications",
    );
    const alerts = SETTINGS_SECTIONS.find((section) => section.id === "alerts");
    expect(sounds?.label).toBe("Sounds");
    expect(alerts?.label).toBe("Alerts");
    // Different controls, so different icons too (the rail-table rule).
    expect(sounds?.icon).not.toBe(alerts?.icon);
  });

  it("puts Getting started before General in the application settings order", () => {
    expect(SETTINGS_SECTIONS.slice(0, 2).map((section) => section.id)).toEqual([
      "getting-started",
      "general",
    ]);
  });

  it("shows Getting started completion progress in the sidebar", async () => {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    const progress = await screen.findByRole("progressbar", {
      name: "Getting started",
    });
    expect(progress.getAttribute("aria-valuenow")).toBe("0");
    // Three, not four: this shell has no browser view, so the browser
    // sign-ins guide is not offered and is left out of the count.
    expect(progress.getAttribute("aria-valuemax")).toBe("3");

    useOnboardingStore.getState().complete();

    expect(
      (
        await screen.findByRole("progressbar", {
          name: "Getting started",
        })
      ).getAttribute("aria-valuenow"),
    ).toBe("1");
  });

  it("drops the Guide group once every Getting started step is done", async () => {
    guideComplete.current = true;
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    await screen.findByTestId("settings-sidebar-item-general");
    expect(
      screen.queryByTestId("settings-sidebar-item-getting-started"),
    ).toBeNull();
  });

  it("delays sub-leader digit badges in settings navigation", async () => {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    expect(await screen.findByText("General")).toBeDefined();
    vi.useFakeTimers();
    expect(screen.queryByTestId("settings-section-digit-1")).toBeNull();

    fireEvent.keyDown(window, {
      code: "AltLeft",
      key: "Alt",
      altKey: true,
    });
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(screen.queryByTestId("settings-section-digit-1")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("settings-section-digit-1")).toBeDefined();
  });

  // Guards the `requiresLocalHost` removal: Shell used to be dimmed for a
  // remote host. Host Diagnostics is no longer a sidebar row. A remote pick
  // must render Shell like any other always-available section.
  it("does not dim the Shell row while a remote host is scoped", async () => {
    const { hostScopeOptionFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    scopeOverrides.current = {
      client: null,
      host: hostScopeOptionFixture({
        hostId: "host-remote",
        name: "Remote Box",
        isLocalMachine: false,
      }),
    };
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    const shellLink = await screen.findByTestId("settings-sidebar-item-shell");
    expect(
      screen.queryByTestId("settings-sidebar-item-diagnostics"),
    ).toBeNull();
    // Not the current route, so an undimmed inactive row is the plain
    // `text-foreground/70` class every other inactive row carries.
    expect(shellLink.className).not.toContain("text-foreground/40");
    expect(shellLink.className).toContain("text-foreground/70");
  });
});

// The two variants want OPPOSITE history semantics from the same Link: the
// rail's sections are peers on one screen, so switching sections must not
// grow the stack (back leaves settings in one step); the mobile list is a
// drill-down, so entering a section must push (back returns to the list, not
// to whatever preceded settings). These assert through the history itself -
// the user-observable anchor is where back() lands - rather than through the
// Link's props.
describe("<SettingsSidebar /> section navigation history", () => {
  afterEach(() => {
    cleanup();
  });

  function buildVariantRouter(
    initialEntries: Array<string>,
    variant: SettingsSidebarVariant,
  ) {
    const rootRoute = createRootRoute({
      component: () => (
        <>
          <SettingsSidebar
            mode={{ kind: "route", activeSection: "general" }}
            variant={variant}
          />
          <Outlet />
        </>
      ),
    });
    const taskRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/task-stub",
      component: () => <div data-testid="task-stub" />,
    });
    const settingsIndexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings",
      component: () => <div data-testid="settings-list" />,
    });
    const settingsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: () => <div data-testid="settings-body" />,
    });
    const routeTree = rootRoute.addChildren([
      taskRoute,
      settingsIndexRoute,
      settingsRoute,
    ]);
    return createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries }),
    });
  }

  it("mobile list pushes a section, so back returns to the list", async () => {
    const router = buildVariantRouter(
      ["/task-stub", "/settings"],
      "mobile-list",
    );
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    fireEvent.click(await screen.findByRole("link", { name: "General" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/general");
    });

    act(() => {
      router.history.back();
    });
    expect(router.state.location.pathname).toBe("/settings");
  });

  // Byte-symmetric with the mobile-list case above: same initial entries,
  // same clicked link - the only variable is the variant, so the two tests
  // together pin that the variant alone flips the history semantics.
  it("rail replaces the section entry, so back leaves settings in one step", async () => {
    const router = buildVariantRouter(["/task-stub", "/settings"], "rail");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );

    fireEvent.click(await screen.findByTestId("settings-sidebar-item-general"));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/general");
    });

    act(() => {
      router.history.back();
    });
    expect(router.state.location.pathname).toBe("/task-stub");
  });
});

describe("<SettingsSidebar /> search", () => {
  afterEach(() => {
    cleanup();
    useSettingsSearchStore.setState({ query: "" });
  });

  // The query lives in the store so the modal frame can see a search running,
  // but a visit's search must not greet the next one.
  it("replaces the section list while searching and forgets the query on unmount", async () => {
    const router = buildRouter("/settings/general");
    const view = render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );
    const input = await screen.findByRole("combobox", {
      name: "Search settings",
    });

    fireEvent.change(input, { target: { value: "theme" } });

    expect(useSettingsSearchStore.getState().query).toBe("theme");
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "General" })).toBeNull();

    view.unmount();

    expect(useSettingsSearchStore.getState().query).toBe("");
  });
});

describe("<SettingsSidebar /> new sandbox entry", () => {
  beforeEach(() => {
    cleanup();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ status: "signed-out" });
    runnerHostStub.current = null;
    scopeOverrides.current = { client: null };
    openLinkMock.open.mockClear();
  });

  function renderSidebar(): void {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );
  }

  it("offers no New sandbox… entry: creation happens from the pickers", async () => {
    useAuthStore.setState({ status: "signed-in" });
    renderSidebar();

    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryByTestId("settings-new-sandbox")).toBeNull();
  });

  it("draws no Automations entry, though the deployment offers it and no row exists", async () => {
    useAuthStore.setState({ status: "signed-in" });
    renderSidebar();

    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryByText("Automations")).toBeNull();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  });

  it("offers no Secrets and GitHub row to a signed-in user", async () => {
    runnerHostStub.current = {
      signInUrl: "https://platform.example.dev/sign-in",
      browserView: null,
    };
    useAuthStore.setState({ status: "signed-in" });
    renderSidebar();

    // The rest of the rail rendered, so the row's absence is the assertion.
    expect(await screen.findByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryByTestId("settings-secrets-and-github")).toBeNull();
    expect(screen.queryByText("Secrets and GitHub")).toBeNull();
  });
});

// The scope model, pinned. Every section's group is written out here, so
// moving a section (or adding one) without deciding where it belongs fails
// this suite rather than silently changing which picker, if any, it sits
// under.
const EXPECTED_SECTION_GROUPS: ReadonlyArray<
  readonly [SettingsSectionId, SettingsSectionGroupId]
> = [
  ["getting-started", "guide"],
  ["general", "app"],
  ["appearance", "app"],
  ["browser", "app"],
  ["opening-behavior", "app"],
  ["app-notifications", "app"],
  ["alerts", "app"],
  ["keybindings", "app"],
  ["layout", "app"],
  ["app-diagnostics", "app"],
  ["devices", "account"],
  ["link-phone", "account"],
  ["usage", "account"],
  ["credits", "account"],
  ["notifications", "account"],
  ["delete-account", "account"],
  ["environments", "personal"],
  ["host", "personal"],
  ["worktrees", "personal"],
  ["providers", "personal"],
  ["mcp-servers", "personal"],
  ["skills", "personal"],
  ["permissions", "personal"],
  ["message-review", "personal"],
  ["agents", "personal"],
  ["fallback", "personal"],
  ["shell", "personal"],
  ["browser-agent-access", "personal"],
  ["secrets", "personal"],
  ["sandboxes", "personal"],
  ["storage", "personal"],
  ["members", "personal"],
  ["agent-definitions", "personal"],
  ["machine-setup", "personal"],
  ["diagnostics", "personal"],
  // Dev-only proof pages: offered whenever `import.meta.env.DEV` holds, which
  // is every vitest run, and withheld from production builds.
  ["dev-artifact-proof", "app"],
  ["dev-canvas-proof", "app"],
];

/** The rail's rows by label between a group heading and the next (or rail end), in rail order. */
function rowsBetween(heading: string, nextHeading: string | null): string[] {
  const headings = Array.from(document.querySelectorAll("h2"));
  const from = headings.find((node) => node.textContent === heading);
  const to =
    nextHeading === null
      ? null
      : (headings.find((node) => node.textContent === nextHeading) ?? null);
  if (from === undefined || (nextHeading !== null && to === null)) {
    throw new Error(`the ${heading} group did not render`);
  }
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-testid^='settings-sidebar-item-']",
    ),
  )
    .filter(
      (row) =>
        (from.compareDocumentPosition(row) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0 &&
        (to === null ||
          (to.compareDocumentPosition(row) &
            Node.DOCUMENT_POSITION_PRECEDING) !==
            0),
    )
    .map(
      (row) => row.querySelector("span.flex-1")?.textContent ?? row.textContent,
    );
}

const GROUP_HEADING_BY_ID: Readonly<Record<SettingsSectionGroupId, string>> = {
  guide: "Guide",
  app: "Application",
  personal: "Environment",
  account: "Account",
};

describe("<SettingsSidebar /> scope groups", () => {
  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    setMobileApp(false);
  });

  afterEach(() => {
    cleanup();
    scopeOverrides.current = { client: null };
    globalScopeOverrides.current = { client: null };
    setMobileApp(false);
  });

  async function renderRail(): Promise<HTMLElement> {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );
    await screen.findByTestId("settings-sidebar-item-general");
    const aside = document.querySelector<HTMLElement>(
      "[data-settings-sidebar]",
    );
    if (aside === null) throw new Error("settings sidebar did not render");
    return aside;
  }

  it("orders the groups Guide, Application, Account, Environment", () => {
    expect(SETTINGS_SECTION_GROUPS.map((group) => group.id)).toEqual([
      "guide",
      "app",
      "account",
      "personal",
    ]);
    expect(SETTINGS_SECTION_GROUPS.map((group) => group.label)).toEqual([
      "Guide",
      "Application",
      "Account",
      "Environment",
    ]);
  });

  it.each(EXPECTED_SECTION_GROUPS)(
    "files the %s section under the %s group",
    (id, group) => {
      expect(
        SETTINGS_SECTIONS.find((section) => section.id === id)?.group,
      ).toBe(group);
    },
  );

  it("lists exactly the sections the group table names, in the same order", () => {
    expect(SETTINGS_SECTIONS.map((section) => section.id)).toEqual(
      EXPECTED_SECTION_GROUPS.map(([id]) => id),
    );
  });

  it("renders a heading for every group but Guide, in order", async () => {
    const aside = await renderRail();

    const headings = Array.from(aside.querySelectorAll("h2")).map(
      (heading) => heading.textContent,
    );
    expect(headings).toEqual(["Application", "Account", "Environment"]);
  });

  it.each([true, false])(
    "files each rendered row under its group's heading (soundtrack offered: %s)",
    async (soundtrackOffered) => {
      soundtrackOfferedMock.value = soundtrackOffered;
      const aside = await renderRail();

      // Walk the rail in document order, filing every row under the heading
      // above it. Guide has no heading, so its rows are the ones before the
      // first.
      const filed = new Map<string, Array<string>>();
      let current = GROUP_HEADING_BY_ID.guide;
      filed.set(current, []);
      for (const node of aside.querySelectorAll<HTMLElement>(
        "h2, [data-testid^='settings-sidebar-item-']",
      )) {
        if (node.tagName === "H2") {
          current = node.textContent;
          filed.set(current, []);
          continue;
        }
        filed
          .get(current)
          ?.push(
            node.dataset.testid?.replace("settings-sidebar-item-", "") ?? "",
          );
      }

      // Desktop: Delete account is offered by the installed mobile app only.
      // Environments is rendered as the Environment switcher card at the top
      // of the Environment group (`environment-picker-trigger`), not as a
      // `settings-sidebar-item-*` row; Machine setup, Agent definitions,
      // Browser agent access and Notifications are retired from navigation;
      // Members and Message review are team pages. The default pick is Personal.
      const omittedIds = new Set<string>([
        "delete-account",
        "environments",
        "machine-setup",
        "agent-definitions",
        "browser-agent-access",
        "notifications",
        "members",
        "message-review",
        "diagnostics",
        "layout",
      ]);
      const expected = new Map<string, Array<string>>();
      for (const [id, group] of EXPECTED_SECTION_GROUPS) {
        if (omittedIds.has(id)) continue;
        // Sounds holds only the soundtrack, so a build without one has no row.
        if (id === "app-notifications" && !soundtrackOffered) continue;
        const heading = GROUP_HEADING_BY_ID[group];
        expected.set(heading, [...(expected.get(heading) ?? []), id]);
      }
      expect(Object.fromEntries(filed)).toEqual(Object.fromEntries(expected));
    },
  );

  it("lists Skills in the Environment group, right after Connectors, and not in Account", async () => {
    await renderRail();

    expect(rowsBetween("Account", "Environment")).not.toContain("Skills");
    const environmentRows = rowsBetween("Environment", null);
    expect(environmentRows.indexOf("Skills")).toBe(
      environmentRows.indexOf("Connectors") + 1,
    );
  });

  it("does not list the retired Notifications page, on any build", async () => {
    await renderRail();

    expect(
      screen.queryByTestId("settings-sidebar-item-notifications"),
    ).toBeNull();
    expect(screen.getByTestId("settings-sidebar-item-alerts")).toBeTruthy();
  });

  it("lists Hosts then Worktrees at the top of Environment, with no host switcher or Diagnostics item", async () => {
    await renderRail();

    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
    expect(
      screen.queryByTestId("settings-sidebar-item-diagnostics"),
    ).toBeNull();
    expect(screen.queryByRole("heading", { name: "Hosts" })).toBeNull();

    const follows = (earlier: HTMLElement, later: HTMLElement): boolean =>
      (earlier.compareDocumentPosition(later) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0;
    const hostItem = screen.getByTestId("settings-sidebar-item-host");
    const worktreesItem = screen.getByTestId("settings-sidebar-item-worktrees");
    const providersItem = screen.getByTestId("settings-sidebar-item-providers");
    expect(follows(hostItem, worktreesItem)).toBe(true);
    expect(follows(worktreesItem, providersItem)).toBe(true);
  });
});

describe("<SettingsSidebar /> Environment pick", () => {
  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    setMobileApp(false);
  });

  afterEach(() => {
    teamList.role = "admin";
    teamList.success = true;
    cleanup();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    scopeOverrides.current = { client: null };
    globalScopeOverrides.current = { client: null };
  });

  async function renderRail(): Promise<void> {
    const router = buildRouter("/settings/general");
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );
    await screen.findByTestId("settings-sidebar-item-general");
  }

  const present = (id: string): boolean =>
    screen.queryByTestId(`settings-sidebar-item-${id}`) !== null;

  /** The Environment group's rows by label, in rail order. */
  function environmentRows(): string[] {
    return rowsBetween("Environment", null);
  }

  it("labels the local Hosts sidebar row from its host platform", async () => {
    for (const [platform, label] of [
      ["darwin-arm64", "This Mac"],
      ["win32-x64", "This computer"],
      ["linux-x64", "This computer"],
      [null, "This computer"],
    ] as const) {
      cleanup();
      const local = hostScopeOptionFixture({
        hostId: "target-local",
        name: "Target computer",
        platform,
        isLocalMachine: true,
      });
      const viewer = hostScopeOptionFixture({
        hostId: "viewer-mac",
        name: "Viewer Mac",
        platform: "darwin-arm64",
        isLocalMachine: false,
      });
      globalScopeOverrides.current = { hosts: [local, viewer] };
      useSettingsEnvironmentPickStore.setState({
        pick: {
          kind: "local",
          hostId: local.hostId,
          hostName: local.name,
        },
        defaultPick: PERSONAL_PICK,
      });

      await renderRail();

      expect(
        screen.getByTestId("settings-hosts-sidebar-meta").textContent,
      ).toBe(label);
    }
  });

  const PERSONAL_ROWS = [
    "Hosts",
    "Worktrees",
    "Providers",
    "Connectors",
    "Skills",
    "Permissions",
    "Agents",
    "Model routing",
    "Variables & shells",
    "Secrets",
    "Sandboxes",
    "Storage",
  ];

  const LOCAL_ROWS = [
    "Host",
    "Worktrees",
    "Providers",
    "Skills",
    "Permissions",
    "Agents",
    "Model routing",
    "Variables & shells",
  ];

  it("lists Personal's Environment rows exactly, with no retired page and no Members", async () => {
    await renderRail();

    expect(environmentRows()).toEqual(PERSONAL_ROWS);
    expect(present("machine-setup")).toBe(false);
    expect(present("agent-definitions")).toBe(false);
    expect(present("browser-agent-access")).toBe(false);
    expect(present("credits")).toBe(true);
  });

  it("keeps Skills visible under a Local pick, and hides Connectors, Secrets, Sandboxes, Storage and Members", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-old", hostName: "Old laptop" },
    });

    await renderRail();

    expect(environmentRows()).toEqual(LOCAL_ROWS);
  });

  it.each([
    ["editor", true],
    ["viewer", true],
    [null, true],
    ["admin", false],
  ] as const)(
    "hides Message review with role %s and list success %s while keeping Members",
    async (role, success) => {
      teamList.role = role;
      teamList.success = success;
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: "env-team" },
      });
      await renderRail();
      expect(present("members")).toBe(true);
      expect(present("message-review")).toBe(false);
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "Message review" },
      });
      expect(
        screen.queryByRole("option", { name: /Message review/ }),
      ).toBeNull();
    },
  );

  it("shows Message review and Members to the selected team's admin", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-team" },
    });

    await renderRail();

    expect(environmentRows()).toEqual([
      ...PERSONAL_ROWS.slice(0, 6),
      "Message review",
      ...PERSONAL_ROWS.slice(6),
      "Members",
    ]);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "Message review" },
    });
    expect(screen.getByRole("option", { name: /Message review/ })).toBeTruthy();
  });
});
