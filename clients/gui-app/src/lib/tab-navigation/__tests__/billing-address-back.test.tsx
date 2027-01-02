/**
 * A step back over a `/settings/credits?account=` that was refused, on a
 * phone's Settings page, through the real router and tab navigation controller.
 */
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
  pickTeam,
  resetEnvironmentPick,
  type ListedTeam,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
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
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  useSettingsScopeStore,
  useSettingsVisit,
} from "@/stores/settings/settings-scope-store";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useTabsStore } from "@/stores/tabs/store";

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

const BETA: ListedTeam = {
  teamId: "22222222-2222-4222-8222-222222222222",
  environmentId: "env-beta",
  label: "beta",
};
const STRANGER: ListedTeam = {
  teamId: "33333333-3333-4333-8333-333333333333",
  environmentId: "env-gamma",
  label: "gamma",
};

const CREDITS = "/settings/credits";
const NO_ACCESS = "You don't have access to the requested team.";
const BETA_FIGURE = "beta · $25.00 left";

function CreditsPage(): ReactNode {
  return <CreditsSettingsPanel />;
}

function Shell(): ReactNode {
  useSettingsVisit("route");
  return (
    <>
      <TabNavigationRouteBridge />
      <Outlet />
    </>
  );
}

function openRouter() {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: Shell,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: CREDITS,
        component: CreditsPage,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [CREDITS] }),
  });
  const queryClient: QueryClient = makeCreditsQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

/** The user read naming these teams; Billing puts them into the sign-in. */
function userOf(teams: readonly ListedTeam[]) {
  const team = awaitingSeatPayment(teamSubscription(0));
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    teams.map(({ teamId, label }) => ({
      ...team,
      teamID: teamId,
      team: { ...team.team, id: teamId, slug: label },
    })),
  );
}

function signInWith(teams: readonly ListedTeam[]): void {
  useAuthStore.getState().setSignedIn(
    { userId: "u1", userName: "Ada", email: "ada@example.com" },
    { userId: "u1", username: "ada" },
    teams.map((team) => ({
      teamId: team.teamId,
      slug: team.label,
      avatarUrl: null,
    })),
  );
}

/** The account's teams become `teams`, and the environment list says so. */
async function teamsBecome(
  queryClient: QueryClient,
  teams: readonly ListedTeam[],
): Promise<void> {
  listCreditsEnvironments(creditsAuth, teams);
  creditsAuth.fetchAuthenticatedUser.mockResolvedValue(userOf(teams));
  act(() => signInWith(teams));
  await waitFor(() => {
    expect(
      queryClient.getQueryData(
        settingsEnvironmentListKey(
          "u1",
          useAuthStore.getState().shareableTeams,
        ),
      ),
    ).toMatchObject({
      environments: [
        { environmentId: "env-personal" },
        ...teams.map((team) => ({ environmentId: team.environmentId })),
      ],
    });
    expect(queryClient.isFetching()).toBe(0);
  });
}

beforeEach(() => {
  window.localStorage.clear();
  setWindowWidth(PHONE_WIDTH);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsScopeStore.getState().reset();
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.fetchAuthenticatedUser.mockResolvedValue(userOf([BETA]));
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockResolvedValue({
    status: 200,
    text: JSON.stringify({
      organization: { id: BETA.teamId },
      bundleSummary: { bundleRemaining: 25 },
      isOrgAdmin: true,
    }),
  });
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [BETA]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  signInWith([BETA]);
  pickTeam(BETA);
});

afterEach(() => {
  cleanup();
  restoreWindowWidth();
  vi.restoreAllMocks();
  useSettingsScopeStore.getState().reset();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  __resetTabNavigationControllerForTesting();
});

describe("a step back from a refused Billing address on a phone", () => {
  it("goes back to the saved pick's figures and drops the ask", async () => {
    const { router, queryClient } = openRouter();
    expect(await screen.findByText(BETA_FIGURE)).toBeTruthy();
    await act(() =>
      router.navigate({ href: `${CREDITS}?account=${STRANGER.teamId}` }),
    );
    expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
    expect(router.state.location.search).not.toHaveProperty("account");

    act(() => router.history.back());

    expect(await screen.findByText(BETA_FIGURE)).toBeTruthy();
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
    // The team turns up in the list: nothing may move the picker to it.
    await teamsBecome(queryClient, [BETA, STRANGER]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: BETA.environmentId,
    });
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
  });
});
