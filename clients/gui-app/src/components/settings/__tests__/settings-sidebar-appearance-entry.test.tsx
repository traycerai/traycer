import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import {
  matchDigitAction,
  registerBaseLeaderScope,
} from "@/lib/keybindings/dispatch";
import { LEADER_SCOPE_SETTINGS } from "@/lib/keybindings/leader-scope";
import { routerAdapterFor } from "@/lib/keybindings/router-adapter";
import { setMobileApp } from "@/lib/mobile-app";
import { LeaderHeldContext } from "@/providers/keybinding-context";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRouter,
} from "@tanstack/react-router";
import {
  cleanup,
  render as testingRender,
  screen,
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
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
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

// The Environment dropdown reads each registered computer's
// `environment.status` and negotiated version, and the footer's Sandboxes link
// reads the environment list: all `useQuery`s, and this suite mounts no query
// client. "No host has answered" is the honest empty answer; the picker's own
// rows are covered by environment-picker.test.tsx.
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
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
    // The Hosts row's count reads this; "loading" draws no count.
    useHostsRunningConfiguration: () => ({
      hosts: [],
      state: "loading",
      retry: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: undefined }),
}));
vi.mock("@/components/settings/move-sheet", () => ({
  MoveSheet: () => null,
}));
// The Team rows and the trigger's team label read the environment list
// through the window's host client, and this suite mounts no host runtime.
// The rows have their own suite; a Personal pick names no team.
vi.mock("@/components/settings/environment/team-pick-label", () => ({
  usePickedTeamLabel: () => null,
}));
// The Skills entry's count reads the skill store on the person's sign-in,
// which this suite does not mount.
vi.mock("@/components/settings/skill-store/skills-sidebar-count", () => ({
  SkillsSidebarCount: () => null,
}));
// The Guide group leaves the rail once every Getting started step is done;
// the real answer reads several `useQuery`s and this suite mounts no query
// client. Not done, as for a new account.
vi.mock("@/components/onboarding/getting-started-checklist", () => ({
  useGettingStartedGuideIsComplete: () => false,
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
// sweep. Stubbed to the "nothing observed" answer - which is also the
// honest production answer for a fleet with no borrowable sessions, so the
// rows this suite asserts on render exactly as they would there.
//
// The badge's OWN behaviour is covered where it belongs (the host-option row
// and per-host isolation suites); stubbing it here keeps a navigation test from
// silently becoming a fleet-polling test.
// Returns the SHARED constant rather than a literal spelled out here. A mock
// factory is not type-checked against the module it replaces, so a hand-written
// view silently loses any field added later - and `undefined` is not `null`, so
// the row's badge would have read "last seen undefined" on every host while
// this navigation suite went on passing. The whole point of exporting
// `UNKNOWN_FLEET_UPDATE_VIEW` is that no caller, test or otherwise, writes one
// of these by hand.
// Mocked because the environment label is not what this suite tests.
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
// does not mount. It is irrelevant to navigation, and has its own suite.
vi.mock("@/components/hosts/sandbox-balance-banner", () => ({
  SandboxBalanceBanner: () => null,
}));

const soundtrackOfferedMock = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => soundtrackOfferedMock.value,
}));

/** Alt held, and owned by the settings scope, so the rail draws its digits. */
const ALT_OWNED_BY_SETTINGS = {
  modHeld: false,
  altHeld: true,
  modShiftHeld: false,
  modOwnerScopeId: null,
  altOwnerScopeId: LEADER_SCOPE_SETTINGS,
  modShiftOwnerScopeId: null,
} as const;

function ModalRail(): ReactNode {
  const section = useSettingsSectionStore(
    (state) => state.section ?? "general",
  );
  return (
    <LeaderHeldContext.Provider value={ALT_OWNED_BY_SETTINGS}>
      <SettingsSidebar
        mode={{
          kind: "modal",
          activeSection: section,
          onSelect: (next) => {
            useSettingsSectionStore.getState().setSection(next);
          },
        }}
        variant="rail"
      />
    </LeaderHeldContext.Provider>
  );
}

function buildRouter(initialPath: string): AnyRouter {
  const rootRoute = createRootRoute({
    component: ModalRail,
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

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    value: width,
    configurable: true,
    writable: true,
  });
}

async function renderRail(): Promise<AnyRouter> {
  const router = buildRouter("/settings/general");
  render(<RouterProvider router={router} />);
  await screen.findByTestId("settings-sidebar-item-general");
  return router;
}

function rowIds(): string[] {
  return screen
    .getAllByTestId(/^settings-sidebar-item-/)
    .map((row) => row.getAttribute("data-testid") ?? "");
}

/** The row whose badge shows `digit`, which is the row the digit opens. */
function rowShowingDigit(digit: number): HTMLElement {
  const badge = screen.getByTestId(`settings-section-digit-${digit}`);
  const row = badge.closest("[data-testid^='settings-sidebar-item-']");
  if (!(row instanceof HTMLElement)) {
    throw new Error(`digit ${digit} is not drawn on a section row`);
  }
  return row;
}

function pressDigit(router: AnyRouter, digit: number): boolean {
  const unregister = registerBaseLeaderScope(routerAdapterFor(router));
  try {
    const match = matchDigitAction(
      new KeyboardEvent("keydown", {
        code: digit === 0 ? "Digit0" : `Digit${digit}`,
        altKey: true,
      }),
    );
    return match === null ? false : match.run();
  } finally {
    unregister();
  }
}

describe("Appearance & layout in the settings rail", () => {
  beforeEach(() => {
    soundtrackOfferedMock.value = true;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useSettingsSectionStore.setState({ section: "general" });
    publishSettingsSurface((section) => {
      useSettingsSectionStore.getState().setSection(section);
    });
  });

  afterEach(() => {
    cleanup();
    setSystemTabModalApi(null);
    setMobileApp(false);
    setWidth(1024);
    soundtrackOfferedMock.value = true;
    scopeOverrides.current = { client: null };
    useSettingsSectionStore.setState({ section: null });
  });

  it.each([
    { mobile: false, width: 1024 },
    { mobile: false, width: 500 },
    { mobile: true, width: 390 },
  ])(
    "lists Appearance & layout second in Application (mobile $mobile, $width)",
    async ({ mobile, width }) => {
      setMobileApp(mobile);
      setWidth(width);
      await renderRail();

      const ids = rowIds();
      const general = ids.indexOf("settings-sidebar-item-general");
      expect(ids[general + 1]).toBe("settings-sidebar-item-appearance");
      expect(ids).not.toContain("settings-sidebar-item-layout");
      expect(
        screen.getByTestId("settings-sidebar-item-appearance").textContent,
      ).toContain("Appearance & layout");
    },
  );

  it.each([
    { sounds: true, digit: 9, section: "app-diagnostics" },
    { sounds: true, digit: 0, section: "devices" },
    { sounds: false, digit: 8, section: "app-diagnostics" },
    { sounds: false, digit: 9, section: "devices" },
    { sounds: false, digit: 0, section: "link-phone" },
  ] as const)(
    "opens the row that shows digit $digit (sounds $sounds)",
    async ({ sounds, digit, section }) => {
      soundtrackOfferedMock.value = sounds;
      const router = await renderRail();

      const row = rowShowingDigit(digit);
      expect(row.getAttribute("data-testid")).toBe(
        `settings-sidebar-item-${section}`,
      );

      expect(pressDigit(router, digit)).toBe(true);
      expect(useSettingsSectionStore.getState().section).toBe(section);
      expect(
        screen
          .getByTestId(`settings-sidebar-item-${section}`)
          .className.includes("bg-accent"),
      ).toBe(true);
    },
  );
});
