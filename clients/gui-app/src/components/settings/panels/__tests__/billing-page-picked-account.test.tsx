import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import { UNRESOLVED_PICK } from "@/lib/settings-environment-pages";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "./credits-auth-fixture";
import {
  ACME,
  BETA,
  listCreditsEnvironments,
  pickPersonal,
  pickTeam,
  resetEnvironmentPick,
} from "./credits-environment-fixture";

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
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {},
    useHostScopeFor: () =>
      hostScopeFixture({ activeHostId: "window-host", host: null }),
  };
});

const BOTH_TEAMS = [
  { teamId: ACME.teamId, slug: "acme", avatarUrl: null },
  { teamId: BETA.teamId, slug: "beta", avatarUrl: null },
];

const alpha = teamSubscription(0);
const betaSubscription = {
  ...teamSubscription(0),
  teamID: BETA.teamId,
  team: { ...alpha.team, id: BETA.teamId, slug: "beta" },
};

function userIn(
  teams: AuthenticatedUser["teamSubscriptions"],
): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [...teams],
  );
}

function teamAnswer(teamId: string, bundleRemaining: number) {
  return {
    status: 200,
    text: JSON.stringify({
      organization: { id: teamId },
      bundleSummary: { bundleRemaining },
      isOrgAdmin: true,
    }),
  };
}

let queryClient: QueryClient;

function mountPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
}

function expectNoAmountOrBillingLink(): void {
  expect(screen.queryByTestId("credits-ready")).toBeNull();
  expect(document.body.textContent).not.toMatch(/\$\d/);
  expect(
    screen.queryByRole("button", { name: /Add credits|View team billing/ }),
  ).toBeNull();
}

beforeEach(() => {
  queryClient = makeCreditsQueryClient();
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
    userIn([alpha, betaSubscription]),
  );
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockImplementation((request) =>
    Promise.resolve(
      request.url.endsWith("/beta")
        ? teamAnswer(BETA.teamId, 25)
        : teamAnswer(ACME.teamId, 18.25),
    ),
  );
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME, BETA]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      BOTH_TEAMS,
    );
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
});

describe("Billing shows the account the Environment picker picked", () => {
  it("says a Local computer uses the personal account, over the personal figure", async () => {
    useSettingsEnvironmentPickStore.getState().setPick({
      kind: "local",
      hostId: "host-9",
      hostName: "studio",
    });
    mountPanel();

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(screen.getByTestId("credits-local-account").textContent).toBe(
      "studio uses your personal account.",
    );
  });

  it("says nothing of a computer on the Personal pick", async () => {
    mountPanel();

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(screen.queryByTestId("credits-local-account")).toBeNull();
  });

  it("waits, with no amount and no credits read, while the picker has no answer", () => {
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
    });
    mountPanel();

    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expectNoAmountOrBillingLink();
    expect(creditsAuth.fetchAuthenticatedUser).not.toHaveBeenCalled();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
  });

  it("says there is no access to a picked team it never read the name of", async () => {
    listCreditsEnvironments(creditsAuth, [BETA]);
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("credits-error");
    expect(problem.textContent).toBe(
      "You don't have access to this team.Retry",
    );
    expectNoAmountOrBillingLink();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("says this team's credits can't be read when the environment list fails, and reads it again on Retry", async () => {
    creditsAuth.listEnvironments.mockResolvedValueOnce({
      kind: "unavailable",
    });
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("credits-error");
    expect(problem.textContent).toContain("Couldn't read this team's credits.");
    expectNoAmountOrBillingLink();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
  });

  it("names the team whose credits read failed, and never shows Personal's figure", async () => {
    creditsAuth.teamTransport.mockResolvedValue({ status: 503, text: "" });
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("credits-error");
    expect(problem.textContent).toContain("Couldn't read acme's credits.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expectNoAmountOrBillingLink();
  });

  it("follows the picker between Personal and two teams without touching the account context", async () => {
    // The account context names a third account the whole time.
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: BETA.teamId },
    });
    const accountContext = useAccountContextStore.getState().accountContext;
    pickTeam(ACME);
    mountPanel();

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    act(() => pickPersonal());
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    act(() => pickTeam(BETA));
    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    act(() => pickTeam(ACME));
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(useAccountContextStore.getState().accountContext).toBe(
      accountContext,
    );
  });

  it("shows only the last picked team when the first team's answer arrives last", async () => {
    const acmeAnswer = Promise.withResolvers<{
      status: number;
      text: string;
    }>();
    const betaAnswer = Promise.withResolvers<{
      status: number;
      text: string;
    }>();
    creditsAuth.teamTransport.mockImplementation((request) =>
      request.url.endsWith("/beta") ? betaAnswer.promise : acmeAnswer.promise,
    );
    pickTeam(ACME);
    mountPanel();
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );

    act(() => pickTeam(BETA));
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      betaAnswer.resolve(teamAnswer(BETA.teamId, 25));
      await betaAnswer.promise;
    });
    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    await act(async () => {
      acmeAnswer.resolve(teamAnswer(ACME.teamId, 90));
      await acmeAnswer.promise;
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getByText("beta · $25.00 left")).toBeTruthy();
    expect(screen.queryByText(/acme ·/)).toBeNull();
  });

  it("names a team the person is removed from while the page is open, and recovers on Retry once access returns", async () => {
    pickTeam(ACME);
    mountPanel();
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();

    creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
      userIn([betaSubscription]),
    );
    listCreditsEnvironments(creditsAuth, [BETA]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh credits" }));

    expect(await screen.findByText("You're no longer in acme.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expectNoAmountOrBillingLink();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });

    creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
      userIn([alpha, betaSubscription]),
    );
    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
  });
});
