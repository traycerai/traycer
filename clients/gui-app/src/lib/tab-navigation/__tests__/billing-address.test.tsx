/**
 * `/settings/credits?account=` through the real router, tab navigation
 * controller, route bridge and system modal: the address asks Billing for an
 * account, the Environment picker moves to it, and the parameter is gone.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  listCreditsEnvironments,
  pickPersonal,
  pickTeam,
  resetEnvironmentPick,
  type ListedTeam,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import { epicPathname } from "@/lib/routes";
import {
  awaitingSeatPayment,
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  creditsDestination,
  useSettingsScopeStore,
  useSettingsVisit,
} from "@/stores/settings/settings-scope-store";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionDeparture } from "@/stores/tabs/settings-open-intent-store";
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
import { holdEnvironmentList } from "./settings-address-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
}));

const ACME: ListedTeam = {
  teamId: "abcdef11-1111-4111-8111-111111111111",
  environmentId: "env-acme",
  label: "acme",
};
const BETA: ListedTeam = {
  teamId: "22222222-2222-4222-8222-222222222222",
  environmentId: "env-beta",
  label: "beta",
};
const STRANGER_TEAM_ID = "33333333-3333-4333-8333-333333333333";

const shell: { modal: SystemTabModalApi | null } = { modal: null };

function SettingsBody(props: { readonly section: string }): ReactNode {
  return props.section === "credits" ? (
    <CreditsSettingsPanel />
  ) : (
    <p>Another settings page</p>
  );
}

function ModalBody(props: {
  readonly section: Parameters<typeof useSettingsSectionDeparture>[0];
}): ReactNode {
  useSettingsSectionDeparture(props.section);
  return (
    <div data-testid="settings-modal">
      <SettingsBody section={props.section ?? "general"} />
    </div>
  );
}

function Shell(): ReactNode {
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  const settingsRoute = useRouterState({
    select: (state) => state.location.pathname.startsWith("/settings/"),
  });
  let surface: "modal" | "route" | null = null;
  if (modal.active?.kind === "settings") surface = "modal";
  else if (settingsRoute) surface = "route";
  useSettingsVisit(surface);
  useEffect(() => {
    shell.modal = modal;
    setSystemTabModalApi(modal);
    return () => setSystemTabModalApi(null);
  }, [modal]);
  return (
    <>
      <TabNavigationRouteBridge />
      {modal.active?.kind === "settings" ? (
        <ModalBody section={modal.active.section} />
      ) : null}
      <Outlet />
    </>
  );
}

function openRouter(entries: ReadonlyArray<string>) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: Shell,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/task/$epicId/$tabId",
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings/credits",
        component: () => <SettingsBodyOnPage section="credits" />,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings/usage",
        component: () => <SettingsBodyOnPage section="usage" />,
      }),
    ]),
    history: createMemoryHistory({
      initialEntries: [...entries],
      initialIndex: entries.length - 1,
    }),
  });
  render(
    <QueryClientProvider client={makeCreditsQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/** The phone's page: on a wide window the modal draws Settings instead. */
function SettingsBodyOnPage(props: { readonly section: string }): ReactNode {
  return window.innerWidth === PHONE_WIDTH ? (
    <SettingsBody section={props.section} />
  ) : null;
}

function seedTask(): string {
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

function billingAddress(account: string): string {
  return `/settings/credits?account=${account}`;
}

function teamUser() {
  const acme = awaitingSeatPayment(teamSubscription(0));
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [ACME, BETA].map((team) => ({
      ...acme,
      teamID: team.teamId,
      team: { ...acme.team, id: team.teamId, slug: team.label },
    })),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  setWindowWidth(DESKTOP_WIDTH);
  setSystemModalsAvailable(true);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useSettingsScopeStore.getState().reset();
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
  shell.modal = null;
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.fetchAuthenticatedUser.mockResolvedValue(teamUser());
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockImplementation((request) => {
    const beta = request.url.endsWith("/beta");
    return Promise.resolve({
      status: 200,
      text: JSON.stringify({
        organization: { id: beta ? BETA.teamId : ACME.teamId },
        bundleSummary: { bundleRemaining: beta ? 25 : 18.25 },
        isOrgAdmin: true,
      }),
    });
  });
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME, BETA]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSignedIn(
    { userId: "u1", userName: "Ada", email: "ada@example.com" },
    { userId: "u1", username: "ada" },
    [ACME, BETA].map((team) => ({
      teamId: team.teamId,
      slug: team.label,
      avatarUrl: null,
    })),
  );
});

afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  setSystemModalsAvailable(false);
  restoreWindowWidth();
  vi.restoreAllMocks();
  useSettingsScopeStore.getState().reset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  __resetTabNavigationControllerForTesting();
});

const WIDTHS = [
  { surface: "modal", width: DESKTOP_WIDTH },
  { surface: "page", width: PHONE_WIDTH },
] as const;

describe.each(WIDTHS)("a Billing address as the $surface", ({ width }) => {
  beforeEach(() => setWindowWidth(width));

  it.each([
    {
      account: "personal",
      saved: ACME,
      figure: "Personal · $70.00 left",
      pick: { kind: "personal" },
    },
    {
      account: ACME.teamId,
      saved: null,
      figure: "acme · $18.25 left",
      pick: { kind: "team", environmentId: ACME.environmentId },
    },
  ])(
    "shows $account, moves the picker there and drops the parameter",
    async ({ account, saved, figure, pick }) => {
      if (saved !== null) pickTeam(saved);
      const router = openRouter([seedTask(), billingAddress(account)]);

      expect(await screen.findByText(figure)).toBeTruthy();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
      expect(router.state.location.search).not.toHaveProperty("account");
    },
  );

  it("says there is no access to a team the person is not in, and keeps the saved pick", async () => {
    pickTeam(BETA);
    const router = openRouter([seedTask(), billingAddress(STRANGER_TEAM_ID)]);

    expect(
      await screen.findByText("You don't have access to the requested team."),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: BETA.environmentId,
    });
    expect(screen.queryByText(/\$\d/)).toBeNull();
    expect(router.state.location.search).not.toHaveProperty("account");
  });

  it("ignores a value that names no account, and still drops it", async () => {
    pickTeam(BETA);
    const router = openRouter([seedTask(), billingAddress("acme")]);

    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: BETA.environmentId,
    });
    expect(router.state.location.search).not.toHaveProperty("account");
  });

  it("shows the saved account after a later address names no account", async () => {
    pickTeam(BETA);
    const release = holdEnvironmentList();
    const router = openRouter([seedTask(), billingAddress(ACME.teamId)]);
    await waitFor(() =>
      expect(useSettingsScopeStore.getState().credits).not.toBeNull(),
    );

    await act(() => router.navigate({ href: billingAddress("acme") }));
    release();

    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: BETA.environmentId,
    });
  });

  it("follows an in-app ask at an address that names no account", async () => {
    pickTeam(BETA);
    const router = openRouter([seedTask()]);
    act(() =>
      useSettingsScopeStore.setState({
        credits: creditsDestination(
          { type: "TEAM", teamId: ACME.teamId },
          null,
        ),
      }),
    );

    await act(() => router.navigate({ href: "/settings/credits" }));

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("opens the team an address names in capitals", async () => {
    openRouter([seedTask(), billingAddress(ACME.teamId.toUpperCase())]);

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("asks from Settings already open on another section", async () => {
    const taskPath = seedTask();
    const router = openRouter([taskPath, "/settings/usage"]);
    expect(await screen.findByText("Another settings page")).toBeTruthy();

    await act(async () => {
      await router.navigate({ href: billingAddress(ACME.teamId) });
    });

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(screen.queryByText("Another settings page")).toBeNull();
    expect(router.state.location.search).not.toHaveProperty("account");
  });
});

describe("after a Billing address", () => {
  it("keeps other search on the phone's page", async () => {
    setWindowWidth(PHONE_WIDTH);
    const router = openRouter([
      seedTask(),
      `${billingAddress("personal")}&ref=mail`,
    ]);

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(router.state.location.search).toEqual({ ref: "mail" });
  });

  it("lets a later pick win, and Back and Forward do not ask again", async () => {
    setWindowWidth(PHONE_WIDTH);
    const taskPath = seedTask();
    const router = openRouter([taskPath, billingAddress(ACME.teamId)]);
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();

    act(() => pickPersonal());
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    act(() => router.history.back());
    await waitFor(() => expect(router.state.location.pathname).toBe(taskPath));
    act(() => router.history.forward());

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(screen.queryByText("acme · $18.25 left")).toBeNull();
  });

  it("opens the modal over the app, which closing leaves the person in", async () => {
    const taskPath = seedTask();
    const router = openRouter([billingAddress(ACME.teamId)]);
    expect(await screen.findByTestId("settings-modal")).toBeTruthy();
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(router.state.location.pathname).toBe(taskPath);

    act(() => shell.modal?.close());

    await waitFor(() =>
      expect(screen.queryByTestId("settings-modal")).toBeNull(),
    );
    expect(router.state.location.pathname).toBe(taskPath);
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });
});
