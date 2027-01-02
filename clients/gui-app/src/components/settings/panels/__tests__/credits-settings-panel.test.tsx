import {
  fundedUser,
  sharedUser,
  teamCreditLeft,
  trialLine,
} from "@/lib/auth/__tests__/credit-left-fixture";
import type {
  AuthenticatedUser,
  AuthenticatedUserCampaignCredit,
  AuthenticatedUserCreditLeft,
  TraycerTeamSubscription,
} from "@traycer/protocol/auth";
import {
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import type {
  ClaimCreditOfferFetchResult,
  ListCreditOffersFetchResult,
} from "@traycer-clients/shared/auth/credit-offers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import { tooltipTextFor } from "@/components/ui/__tests__/tooltip-probe";
import {
  awaitingSeatPayment,
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { setMobileApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  creditsDestination,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import { sampledMinuteNow } from "@/lib/relative-time";
import { authQueryKeys } from "@/lib/query-keys";
import { CreditLeftView } from "../credit-left-views";
import { CREDITS_PAGE } from "../credits-settings.definitions";
import {
  creditsAuth,
  CREDITS_INITIAL_SHAREABLE_TEAMS,
  CreditsAuthFixture,
  makeCreditsQueryClient,
  selectCreditsAuthFixture,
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

const mocks = vi.hoisted(() => ({
  data: null as AuthenticatedUser | null,
  storefront: null as IAppStorefrontHost | null,
  openLink: vi.fn(() => Promise.resolve()),
  toastFromAuthError: vi.fn<(error: unknown, fallback: string) => void>(),
}));

vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));

vi.mock("@/lib/auth-error-toast", () => ({
  toastFromAuthError: mocks.toastFromAuthError,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => mocks.openLink,
}));

vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://traycer.ai/sign-in",
    appStorefront: mocks.storefront,
  }),
}));

import { CreditsSettingsPanel } from "../credits-settings-panel";
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../../__tests__/buying-cases";

let queryClient: QueryClient;

function mountPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
}

async function renderPanel() {
  const view = mountPanel();
  if (vi.isFakeTimers()) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return view;
  }
  await waitFor(() =>
    expect(
      screen.queryByTestId("credits-ready") ??
        screen.queryByTestId("credits-error"),
    ).toBeTruthy(),
  );
  return view;
}

beforeEach(() => {
  selectCreditsAuthFixture(creditsAuth);
  queryClient = makeCreditsQueryClient();
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.fetchAuthenticatedUser.mockImplementation(() =>
    Promise.resolve(mocks.data),
  );
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  creditsAuth.claimCreditOffer.mockReset();
  mocks.toastFromAuthError.mockReset();
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockResolvedValue({
    status: 200,
    text: JSON.stringify({
      organization: { id: "team-1" },
      bundleSummary: { bundleRemaining: 18.25 },
      isOrgAdmin: true,
    }),
  });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      CREDITS_INITIAL_SHAREABLE_TEAMS,
    );
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME, BETA]);
  resetEnvironmentPick();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  mocks.storefront = null;
  leaveBuyingCase();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsScopeStore.setState({ credits: null });
});

describe("CreditsSettingsPanel", () => {
  function selectTeam(): void {
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [awaitingSeatPayment(teamSubscription(0))],
    );
    pickTeam(ACME);
  }

  beforeEach(() => {
    mocks.data = null;
    mocks.openLink.mockClear();
    setMobileApp(false);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it("switches from the personal lines to the selected team's seat and budget", async () => {
    mocks.data = fundedUser;
    await renderPanel();
    expect(screen.getByText("Your personal credit")).toBeTruthy();
    expect(screen.getByText("$88.00")).toBeTruthy();
    expect(screen.getByText("Only for model use")).toBeTruthy();
    expect(screen.getByText("For anything")).toBeTruthy();
    expect(screen.queryByTestId("credits-remaining")).toBeNull();

    act(() => pickTeam(ACME));
    expect(await screen.findByText("Your credit in acme")).toBeTruthy();
    expect(screen.queryByText("Your personal credit")).toBeNull();
    expect(screen.getByText("$23.00")).toBeTruthy();
    expect(screen.getByText("With your seat")).toBeTruthy();
    expect(
      screen.getByText(/^Of your \$15\.00 budget\. Starts again on /),
    ).toBeTruthy();
    expect(screen.queryByText("Only for model use")).toBeNull();
    expect(screen.queryByTestId("team-credit-left")).toBeNull();
  });

  it("names, bills and picks the account it was opened for, not the team picked before", async () => {
    mocks.data = fundedUser;
    pickTeam(ACME);
    useSettingsScopeStore.setState({
      credits: creditsDestination({ type: "PERSONAL" }, null),
    });
    await renderPanel();

    expect(screen.getByText("Your personal credit")).toBeTruthy();
    expect(screen.getByText("$88.00")).toBeTruthy();
    expect(screen.queryByText(/acme/)).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/billing?from=app",
      "account",
      expect.objectContaining({ type: "click" }),
    );
  });

  it("shows the team's shared credit separately below the member's own total", async () => {
    mocks.data = sharedUser;
    pickTeam(ACME);
    await renderPanel();
    expect(screen.getByText("$23.00")).toBeTruthy();
    const shared = within(screen.getByTestId("team-credit-left"));
    expect(shared.getByText("The team's shared credit")).toBeTruthy();
    expect(
      shared.getByText("Your own use of it is limited to your budget."),
    ).toBeTruthy();
    expect(shared.getByText("$9.00")).toBeTruthy();
    expect(shared.getByText("For anything")).toBeTruthy();
  });

  function expectNoTeamAmountOrLink(): void {
    expect(screen.queryByTestId("credits-ready")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$\d/);
    expect(
      screen.queryByRole("button", { name: /Add credits|View team billing/ }),
    ).toBeNull();
  }

  it.each([
    { others: "no team's entry", teamCreditLeft: undefined },
    {
      others: "only another team's entry",
      teamCreditLeft: [{ ...teamCreditLeft[0], teamId: BETA.teamId }],
    },
  ])(
    "says a team's balance couldn't be read, not that it is zero, with $others, and shows it after Retry",
    async ({ teamCreditLeft: entries }) => {
      mocks.data = {
        ...fundedUser,
        teamCreditLeft: entries,
        teamSubscriptions: [teamSubscription(100)],
      };
      pickTeam(ACME);
      await renderPanel();

      expect(screen.getByTestId("credits-error").textContent).toContain(
        "Couldn't read acme's credits.",
      );
      expectNoTeamAmountOrLink();

      mocks.data = sharedUser;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByText("Your credit in acme")).toBeTruthy();
      expect(screen.getByText("$23.00")).toBeTruthy();
      expect(screen.queryByTestId("credits-error")).toBeNull();
      expect(screen.getByRole("button", { name: "Add credits" })).toBeTruthy();
    },
  );

  it("shows $0.00 and the link for a team with no billing account", async () => {
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [{ ...teamSubscription(0), customerId: "" }],
    );
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0 },
        isOrgAdmin: true,
      }),
    });
    pickTeam(ACME);
    await renderPanel();

    expect(await screen.findByTestId("credits-remaining")).toHaveProperty(
      "textContent",
      "acme · $0.00 left",
    );
    expect(screen.queryByTestId("credits-error")).toBeNull();
    expect(screen.getByRole("button", { name: "Add credits" })).toBeTruthy();
  });

  it("shows $0.00 and the link for a team whose read total is zero", async () => {
    mocks.data = {
      ...sharedUser,
      teamCreditLeft: [
        {
          ...teamCreditLeft[0],
          total: 0,
          seat: { left: 0, renewsAt: null },
          budget: { left: 0, of: 0, low: false, renewsAt: null },
          account: { total: 0, lines: [] },
        },
      ],
    };
    pickTeam(ACME);
    await renderPanel();

    expect(await screen.findByText("Your credit in acme")).toBeTruthy();
    expect(screen.getByTestId("credits-ready").textContent).toContain("$0.00");
    expect(screen.queryByTestId("credits-error")).toBeNull();
    expect(screen.getByRole("button", { name: "Add credits" })).toBeTruthy();
  });

  it("shows the balance and no error for a seat awaiting payment", async () => {
    mocks.data = {
      ...fundedUser,
      teamCreditLeft: undefined,
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(100))],
    };
    pickTeam(ACME);
    await renderPanel();

    expect(await screen.findByTestId("credits-remaining")).toHaveProperty(
      "textContent",
      "acme · $18.25 left",
    );
    expect(screen.queryByTestId("credits-error")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$(70|88)\.00/);
  });

  it("keeps the reader's total, with no link, while the team's own account is unread", async () => {
    mocks.data = fundedUser;
    pickTeam(ACME);
    await renderPanel();

    expect(await screen.findByText("Your credit in acme")).toBeTruthy();
    expect(screen.getByText("$23.00")).toBeTruthy();
    expect(screen.getByTestId("credits-error").textContent).toContain(
      "Couldn't read acme's credits.",
    );
    expect(
      screen.queryByRole("button", { name: /Add credits|View team billing/ }),
    ).toBeNull();

    mocks.data = sharedUser;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByTestId("team-credit-left")).toBeTruthy();
    expect(screen.queryByTestId("credits-error")).toBeNull();
    expect(screen.getByRole("button", { name: "Add credits" })).toBeTruthy();
  });

  it.each([true, false])(
    "distinguishes a zero budget from an unassigned seat (assigned: %s)",
    async (assigned) => {
      const member = teamCreditLeft[0];
      const reset = "2999-01-15T00:00:00Z";
      mocks.data = {
        ...fundedUser,
        teamCreditLeft: [
          {
            ...member,
            total: member.seat.left,
            budget: {
              left: 0,
              of: 0,
              low: false,
              renewsAt: assigned ? reset : null,
            },
          },
        ],
      };
      pickTeam(ACME);
      await renderPanel();
      expect(screen.getByText("With your seat")).toBeTruthy();
      if (!assigned) {
        expect(screen.queryByText("Your budget")).toBeNull();
        return;
      }
      const day = new Intl.DateTimeFormat(undefined, {
        day: "numeric",
        month: "short",
      }).format(Date.parse(reset));
      expect(
        screen.getByText(`Of your $0.00 budget. Starts again on ${day}.`),
      ).toBeTruthy();
      const row = screen.getByText("Your budget").closest("li");
      if (!row) throw new Error("Missing budget row");
      expect(row.querySelector('[aria-hidden="true"]')).toBeNull();
    },
  );

  it("keeps both the amounts and their explanations currency-free on installed mobile", async () => {
    setMobileApp(true);
    mocks.data = fundedUser;
    await renderPanel();
    const personal = screen.getByTestId("credit-left");
    expect(personal.textContent).toContain("88.00 credits");
    expect(personal.textContent).toContain("Trial, ends in");
    expect(personal.textContent).not.toContain("$");

    act(() => pickTeam(ACME));
    await screen.findByText("Your credit in acme");
    const member = screen.getByTestId("credit-left");
    expect(member.textContent).toContain("23.00 credits");
    expect(member.textContent).toContain("Of your 15.00 budget.");
    expect(member.textContent).not.toContain("$");
  });

  it("shows the Personal zero balance and Add credits, with the subtitle once", async () => {
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );

    await renderPanel();

    expect(screen.getByTestId("credits-ready").textContent).toBe(
      "Personal · $0.00 leftAdd credits",
    );
    expect(screen.getAllByText(CREDITS_PAGE.description)).toHaveLength(1);
  });

  it("counts credits, not dollars, in the installed app, with no Add credits", async () => {
    setMobileApp(true);
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 30,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );

    await renderPanel();

    expect(screen.getByTestId("credits-remaining").textContent).toMatch(
      /^Personal · [\d,.]+ credits left$/,
    );
    expect(screen.queryByRole("button", { name: /Add credits/ })).toBeNull();
  });

  it("says the read failed, with Retry and the report link", async () => {
    creditsAuth.fetchAuthenticatedUser.mockRejectedValueOnce(
      new Error("offline"),
    );

    await renderPanel();

    const failure = await screen.findByTestId("credits-error");
    expect(failure.textContent).toContain("Couldn't read your credits.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(/Couldn't load your credits/)).toBeNull();
  });

  it("renders the remaining balance at a positive credit amount", async () => {
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 30,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );

    await renderPanel();

    expect(screen.getByTestId("credits-ready").textContent).toBe(
      "Personal · $70.00 leftAdd credits",
    );
  });

  it("opens the dashboard billing page as an account link", async () => {
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );

    await renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Add credits/ }));

    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/billing?from=app",
      "account",
      expect.objectContaining({ type: "click" }),
    );
  });

  it.each([
    [true, "Add credits"],
    [false, "View team billing"],
  ] as const)(
    "shows the verified team balance and team billing action for admin=%s",
    async (isOrgAdmin, label) => {
      selectTeam();
      creditsAuth.teamTransport.mockResolvedValue({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 18.25 },
          isOrgAdmin,
        }),
      });
      render(
        <QueryClientProvider client={queryClient}>
          <CreditsSettingsPanel />
        </QueryClientProvider>,
      );
      expect(await screen.findByTestId("credits-remaining")).toHaveProperty(
        "textContent",
        "acme · $18.25 left",
      );
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(mocks.openLink).toHaveBeenCalledWith(
        // Only a top-up offers the way back to the app.
        label === "Add credits"
          ? "https://traycer.ai/team/acme/billing?from=app"
          : "https://traycer.ai/team/acme/billing",
        "account",
        expect.objectContaining({ type: "click" }),
      );
    },
  );

  it.each(BUYING_CASES)(
    "offers more personal credit on $name only as that place may",
    async (buyingCase) => {
      mocks.storefront = enterBuyingCase(buyingCase);
      mocks.data = userWith(
        userSubscription({
          totalPlanCredits: 0,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      );

      await renderPanel();
      const panel = screen.getByTestId("credits-ready");
      const add = screen.queryByRole("button", { name: "Add credits" });

      expect(
        panel.textContent.includes("You can add credit on our website."),
      ).toBe(buyingCase.offer === "words");
      if (buyingCase.offer !== "link") {
        expect(add).toBeNull();
        if (buyingCase.offer === "nothing") {
          expect(panel.textContent).not.toMatch(SAYS_OF_BUYING);
        }
        return;
      }
      mocks.openLink.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
      expect(mocks.openLink).toHaveBeenCalledWith(
        "https://traycer.ai/billing?from=app",
        "account",
        expect.objectContaining({ type: "click" }),
      );
    },
  );

  it.each(BUYING_CASES)(
    "shows a team's member the team billing page on $name only outside an installed app",
    async (buyingCase) => {
      mocks.storefront = enterBuyingCase(buyingCase);
      selectTeam();
      creditsAuth.teamTransport.mockResolvedValue({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 18.25 },
          isOrgAdmin: false,
        }),
      });

      await renderPanel();
      await screen.findByTestId("credits-remaining");

      expect(
        screen.queryByRole("button", { name: "View team billing" }) === null,
      ).toBe(buyingCase.platform !== null);
      expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
      expect(
        screen.queryByText("You can add credit on our website."),
      ).toBeNull();
    },
  );

  it.each([
    ["missing summary", { organization: { id: "team-1" }, isOrgAdmin: true }],
    [
      "missing role",
      { organization: { id: "team-1" }, bundleSummary: { bundleRemaining: 9 } },
    ],
    [
      "mismatched organization",
      {
        organization: { id: "other" },
        bundleSummary: { bundleRemaining: 9 },
        isOrgAdmin: true,
      },
    ],
  ])(
    "shows a retryable error for a team response with %s",
    async (_name, answer) => {
      selectTeam();
      creditsAuth.teamTransport.mockResolvedValue({
        status: 200,
        text: JSON.stringify(answer),
      });
      await renderPanel();
      expect(await screen.findByTestId("credits-error")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    },
  );

  it("retries a team read, refreshes its role and balance on focus, then refreshes both reads", async () => {
    selectTeam();
    creditsAuth.teamTransport
      .mockResolvedValueOnce({ status: 503, text: "" })
      .mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 18.25 },
          isOrgAdmin: true,
        }),
      });
    await renderPanel();
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    creditsAuth.fetchAuthenticatedUser.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add credits" })).toBeTruthy();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);

    creditsAuth.fetchAuthenticatedUser.mockClear();
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 40 },
        isOrgAdmin: false,
      }),
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);

    creditsAuth.fetchAuthenticatedUser.mockClear();
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 41 },
        isOrgAdmin: true,
      }),
    });
    act(() => {
      window.dispatchEvent(new Event("blur"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await screen.findByText("acme · $41.00 left")).toBeTruthy();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);

    creditsAuth.fetchAuthenticatedUser.mockClear();
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: "not-json",
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByText("acme · $41.00 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "View team billing" }),
    ).toBeNull();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 40 },
        isOrgAdmin: false,
      }),
    });
    creditsAuth.fetchAuthenticatedUser.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
  });

  it("shows zero team credits as credits in the installed app without a billing link", async () => {
    setMobileApp(true);
    selectTeam();
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0 },
        isOrgAdmin: true,
      }),
    });
    await renderPanel();
    expect(await screen.findByText("acme · 0.00 credits left")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "View team billing" }),
    ).toBeNull();
  });

  it("drops a late team balance after switching to Personal", async () => {
    selectTeam();
    const late = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.teamTransport.mockImplementationOnce(() => late.promise);
    const lateQueryClient = makeCreditsQueryClient();
    render(
      <QueryClientProvider client={lateQueryClient}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    act(() => {
      pickPersonal();
    });
    expect(await screen.findByText("Personal · $0.00 left")).toBeTruthy();
    await act(async () => {
      late.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 1000 },
          isOrgAdmin: true,
        }),
      });
      await late.promise;
    });
    await waitFor(() => expect(lateQueryClient.isFetching()).toBe(0));
    expect(screen.queryByText(/acme ·/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/billing?from=app",
      "account",
      expect.objectContaining({ type: "click" }),
    );
  });

  it("rejects a previous user's team answer and a roster answer for the wrong signed-in user", async () => {
    selectTeam();
    const oldAdmin = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.teamTransport.mockImplementationOnce(() => oldAdmin.promise);
    render(
      <QueryClientProvider client={queryClient}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );

    creditsAuth.fetchAuthenticatedUser.mockResolvedValueOnce(mocks.data);
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "u2", userName: "Grace", email: "grace@example.com" },
          { userId: "u2", username: "grace" },
          CREDITS_INITIAL_SHAREABLE_TEAMS,
        );
    });
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByText("acme · $18.25 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "View team billing" }),
    ).toBeNull();

    act(() => {
      oldAdmin.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 90 },
          isOrgAdmin: true,
        }),
      });
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByText("acme · $90.00 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    const returningUser = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [awaitingSeatPayment(teamSubscription(0))],
    );
    creditsAuth.fetchAuthenticatedUser.mockResolvedValueOnce({
      ...returningUser,
      user: { ...returningUser.user, id: "u2" },
    });
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 40 },
        isOrgAdmin: false,
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
  });

  it("uses a changed team slug for the next billing link and keeps the team after confirmed departure", async () => {
    const original = awaitingSeatPayment(teamSubscription(0));
    const renamed = {
      ...original,
      team: { ...original.team, slug: "renamed" },
    };
    selectTeam();
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 18.25 },
        isOrgAdmin: true,
      }),
    });
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 25 },
        isOrgAdmin: true,
      }),
    });
    await renderPanel();
    expect(screen.getByText("acme · $18.25 left")).toBeTruthy();
    mocks.data = {
      ...userWith(
        userSubscription({
          totalPlanCredits: 0,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [renamed],
      ),
    };
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("renamed · $25.00 left")).toBeTruthy();
    expect(creditsAuth.teamTransport).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "GET",
        url: "https://traycer.test/api/organization/renamed",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/team/renamed/billing?from=app",
      "account",
      expect.objectContaining({ type: "click" }),
    );

    cleanup();
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 20,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );
    render(
      <QueryClientProvider client={queryClient}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByText("Personal · $80.00 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
  });

  it("does not read a team with a blank slug", async () => {
    const noSlug = awaitingSeatPayment(teamSubscription(0));
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [{ ...noSlug, team: { ...noSlug.team, slug: " " } }],
    );
    pickTeam(ACME);
    await renderPanel();
    expect(screen.getByTestId("credits-error")).toBeTruthy();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
  });

  it("does not fall back to Personal while a switched team's roster is unresolved", async () => {
    const alpha = awaitingSeatPayment(teamSubscription(0));
    const beta = {
      ...awaitingSeatPayment(teamSubscription(0)),
      teamID: "team-2",
      team: { ...alpha.team, id: "team-2", slug: "beta" },
    };
    const firstRoster = {
      ...userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 10,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [alpha],
      ),
      campaignCredits: [
        {
          campaignId: "offer",
          name: "Personal offer",
          description: null,
          grantCredits: 10,
          remainingCredits: 10,
          endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ],
    };
    const secondRoster = { ...firstRoster, teamSubscriptions: [alpha, beta] };
    mocks.data = firstRoster;
    pickTeam(ACME);
    const oldTeam = Promise.withResolvers<{ status: number; text: string }>();
    const nextRoster = Promise.withResolvers<AuthenticatedUser | null>();
    const nextTeam = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.teamTransport
      .mockImplementationOnce(() => oldTeam.promise)
      .mockImplementationOnce(() => nextTeam.promise);
    const client = makeCreditsQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );

    creditsAuth.fetchAuthenticatedUser.mockImplementationOnce(
      () => nextRoster.promise,
    );
    act(() => {
      pickTeam(BETA);
    });
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2),
    );
    expect(
      screen.queryByRole("button", { name: "View team billing" }),
    ).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
    mocks.data = secondRoster;
    await act(async () => {
      nextRoster.resolve(secondRoster);
      await nextRoster.promise;
    });
    expect(await screen.findByTestId("credits-loading")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
    await act(async () => {
      nextTeam.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-2" },
          bundleSummary: { bundleRemaining: 25 },
          isOrgAdmin: false,
        }),
      });
      await nextTeam.promise;
    });
    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    await act(async () => {
      oldTeam.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 90 },
          isOrgAdmin: true,
        }),
      });
      await oldTeam.promise;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText("beta · $25.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
  });

  it("does not reuse an outstanding admin answer when the same team is reopened on the same client", async () => {
    selectTeam();
    const oldAdmin = Promise.withResolvers<{ status: number; text: string }>();
    const newMember = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.teamTransport.mockImplementationOnce(() => oldAdmin.promise);
    const client = queryClient;
    render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    cleanup();

    creditsAuth.teamTransport.mockImplementationOnce(() => newMember.promise);
    render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(2),
    );
    act(() => {
      oldAdmin.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 90 },
          isOrgAdmin: true,
        }),
      });
    });
    await waitFor(() => expect(client.isFetching()).toBe(1));
    expect(screen.queryByText("acme · $90.00 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();

    act(() => {
      newMember.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 40 },
          isOrgAdmin: false,
        }),
      });
    });
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
  });

  it("does not expose Personal while switching teams during the old roster read", async () => {
    const alpha = awaitingSeatPayment(teamSubscription(0));
    const beta = {
      ...awaitingSeatPayment(teamSubscription(0)),
      teamID: "team-2",
      team: { ...alpha.team, id: "team-2", slug: "beta" },
    };
    const oldRoster = Promise.withResolvers<AuthenticatedUser | null>();
    const newRoster = Promise.withResolvers<AuthenticatedUser | null>();
    const newTeam = Promise.withResolvers<{ status: number; text: string }>();
    const firstUser = {
      ...userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 10,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [alpha],
      ),
      campaignCredits: [
        {
          campaignId: "personal-offer",
          name: "Personal offer",
          description: null,
          grantCredits: 10,
          remainingCredits: 10,
          endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ],
    };
    const secondUser = { ...firstUser, teamSubscriptions: [alpha, beta] };
    mocks.data = secondUser;
    pickTeam(ACME);
    creditsAuth.fetchAuthenticatedUser
      .mockImplementationOnce(() => oldRoster.promise)
      .mockImplementationOnce(() => newRoster.promise);
    creditsAuth.teamTransport.mockImplementationOnce(() => newTeam.promise);
    const client = makeCreditsQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1),
    );

    act(() => {
      pickTeam(BETA);
    });
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();

    act(() => {
      oldRoster.resolve(firstUser);
    });
    await waitFor(() => expect(client.isFetching()).toBe(1));
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
    mocks.data = secondUser;
    act(() => {
      newRoster.resolve(secondUser);
    });
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();

    act(() => {
      newTeam.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-2" },
          bundleSummary: { bundleRemaining: 25 },
          isOrgAdmin: false,
        }),
      });
    });
    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText("Personal offer")).toBeNull();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
  });

  it("ignores a late response from the previous connection", async () => {
    selectTeam();
    const oldTeam = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.teamTransport.mockImplementationOnce(() => oldTeam.promise);
    const client = makeCreditsQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );

    const nextAuth = new CreditsAuthFixture();
    listCreditsEnvironments(nextAuth, [ACME, BETA]);
    nextAuth.fetchAuthenticatedUser.mockResolvedValue(mocks.data);
    nextAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 55 },
        isOrgAdmin: false,
      }),
    });
    selectCreditsAuthFixture(nextAuth);
    view.rerender(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("acme · $55.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();

    await act(async () => {
      oldTeam.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 1000 },
          isOrgAdmin: true,
        }),
      });
      await oldTeam.promise;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText("acme · $55.00 left")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
  });

  it("refreshes roster and team after a return that overlaps an old admin response", async () => {
    selectTeam();
    const adminUser = mocks.data;
    const memberUser = {
      ...userWith(
        userSubscription({
          totalPlanCredits: 0,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [awaitingSeatPayment(teamSubscription(0))],
      ),
    };
    const oldTeam = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.fetchAuthenticatedUser
      .mockResolvedValueOnce(adminUser)
      .mockResolvedValueOnce(memberUser);
    creditsAuth.teamTransport
      .mockImplementationOnce(() => oldTeam.promise)
      .mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 40 },
          isOrgAdmin: false,
        }),
      });
    render(
      <QueryClientProvider client={queryClient}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    act(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      oldTeam.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 18.25 },
          isOrgAdmin: true,
        }),
      });
      await oldTeam.promise;
    });
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2);
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(2);
  });

  it("hides cached team data until reopened roster and team reads settle", async () => {
    selectTeam();
    await renderPanel();
    expect(screen.getByText("acme · $18.25 left")).toBeTruthy();
    const client = queryClient;
    cleanup();

    const roster = Promise.withResolvers<AuthenticatedUser | null>();
    const team = Promise.withResolvers<{ status: number; text: string }>();
    creditsAuth.fetchAuthenticatedUser.mockClear();
    creditsAuth.fetchAuthenticatedUser.mockImplementationOnce(
      () => roster.promise,
    );
    creditsAuth.teamTransport.mockClear();
    creditsAuth.teamTransport.mockImplementationOnce(() => team.promise);
    render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText("acme · $18.25 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();

    await act(async () => {
      roster.resolve({
        ...userWith(
          userSubscription({
            totalPlanCredits: 0,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 0,
          }),
          [awaitingSeatPayment(teamSubscription(0))],
        ),
      });
      await roster.promise;
    });
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText("acme · $18.25 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    await act(async () => {
      team.resolve({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 40 },
          isOrgAdmin: false,
        }),
      });
      await team.promise;
    });
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();

    creditsAuth.fetchAuthenticatedUser.mockRejectedValueOnce(
      new Error("roster unavailable"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByText("acme · $40.00 left")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "View team billing" }),
    ).toBeNull();
  });

  it("recovers an unverified session by retrying the user read only", async () => {
    mocks.data = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [awaitingSeatPayment(teamSubscription(0))],
    );
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "u1", userName: "Ada", email: "ada@example.com" },
        { userId: "u1", username: "ada" },
      );
    pickTeam(ACME);
    const client = makeCreditsQueryClient();
    render(
      <QueryClientProvider client={client}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
    creditsAuth.fetchAuthenticatedUser.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "u1", userName: "Ada", email: "ada@example.com" },
          { userId: "u1", username: "ada" },
          CREDITS_INITIAL_SHAREABLE_TEAMS,
        );
    });
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1);
  });
});

describe("CreditsSettingsPanel credit offers", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  function offer(
    overrides: Partial<AuthenticatedUserCampaignCredit>,
  ): AuthenticatedUserCampaignCredit {
    return {
      campaignId: "c1",
      name: "Launch offer",
      description: "For the launch models",
      grantCredits: 25,
      remainingCredits: 12.5,
      // Five days and an hour out, so the phrase rounds to "5 days" for the
      // whole run.
      endsAt: new Date(Date.now() + 5 * DAY_MS + 60 * 60 * 1000).toISOString(),
      ...overrides,
    };
  }

  function userWithOffers(
    campaignCredits: AuthenticatedUserCampaignCredit[] | undefined,
  ): AuthenticatedUser {
    return {
      ...userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 30,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      ),
      campaignCredits,
    };
  }

  beforeEach(() => {
    mocks.data = null;
    setMobileApp(false);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it("neither asks for nor shows offers in a team context", async () => {
    mocks.data = {
      ...userWithOffers([offer({})]),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(100))],
    };
    pickTeam(ACME);

    await renderPanel();

    expect(await screen.findByTestId("credits-ready")).toBeTruthy();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
    expect(creditsAuth.listCreditOffers).not.toHaveBeenCalled();
  });

  it.each([undefined, []])(
    "renders no offers section when campaignCredits is %j",
    async (campaignCredits) => {
      mocks.data = userWithOffers(campaignCredits);

      await renderPanel();

      expect(screen.getByTestId("credits-ready")).toBeTruthy();
      expect(screen.queryByTestId("credits-offers")).toBeNull();
    },
  );

  it("removes an offer that ends while the panel stays open", async () => {
    vi.useFakeTimers();
    try {
      mocks.data = userWithOffers([
        offer({ endsAt: new Date(Date.now() + 60_000).toISOString() }),
      ]);

      render(
        <QueryClientProvider client={queryClient}>
          <CreditsSettingsPanel />
        </QueryClientProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(screen.getByTestId("credits-offer-row")).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2 * 60_000);
      });

      expect(screen.queryByTestId("credits-offers")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves out an offer that has already ended, and the section with it", async () => {
    mocks.data = userWithOffers([
      offer({ endsAt: new Date(Date.now() - 60 * 1000).toISOString() }),
    ]);

    await renderPanel();

    expect(screen.getByTestId("credits-ready")).toBeTruthy();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
  });

  it("lists each offer in dollars with its name, description and time left", async () => {
    const launch = offer({});
    mocks.data = userWithOffers([
      launch,
      offer({
        campaignId: "c2",
        name: "Plain offer",
        description: null,
        grantCredits: 10,
        remainingCredits: 4,
      }),
    ]);

    await renderPanel();

    const rows = screen.getAllByTestId("credits-offer-row");
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    expect(
      first.querySelector("[data-testid=credits-offer-remaining]")?.textContent,
    ).toBe("$12.50");
    expect(
      first.querySelector("[data-testid=credits-offer-grant]")?.textContent,
    ).toBe("of $25.00");
    expect(first.textContent).toContain("Launch offer");
    expect(first.textContent).toContain("For the launch models");
    expect(
      first.querySelector("[data-testid=credits-offer-time-left]")?.textContent,
    ).toBe("5 days left");
    // The bar is the share left: 12.50 of 25.
    expect(
      first.querySelector<HTMLElement>('[aria-hidden="true"] > div')?.style
        .width,
    ).toBe("50%");
    const timeLeft = first.querySelector(
      "[data-testid=credits-offer-time-left]",
    );
    if (timeLeft === null) throw new Error("no time-left trigger");
    expect(tooltipTextFor(timeLeft)).toBe(
      CREDITS_PAGE.offerEnds(
        new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(launch.endsAt)),
      ),
    );
    // A null description adds no line: the row is figures, name and time.
    expect(second.textContent).toBe("$4.00of $10.00Plain offer5 days left");
  });

  it("counts offers in credits, not dollars, in the installed app", async () => {
    setMobileApp(true);
    mocks.data = userWithOffers([offer({})]);

    await renderPanel();

    expect(screen.getByTestId("credits-offer-remaining").textContent).toBe(
      "12.50 credits",
    );
    expect(screen.getByTestId("credits-offer-grant").textContent).toBe(
      "of 25.00 credits",
    );
    expect(
      screen.queryByRole("button", { name: /Add credits|View team billing/ }),
    ).toBeNull();
  });

  it("keeps offer credit out of the balance", async () => {
    mocks.data = userWithOffers([offer({ remainingCredits: 12.5 })]);
    await renderPanel();

    expect(screen.getByTestId("credits-remaining").textContent).toBe(
      "Personal · $70.00 left",
    );
    expect(screen.getByTestId("credits-offer-remaining").textContent).toBe(
      "$12.50",
    );
  });

  it("explains the terms from the About credit offers button", async () => {
    mocks.data = userWithOffers([offer({})]);

    await renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "About credit offers" }),
    );

    expect(screen.getByText(CREDITS_PAGE.offersTerms)).toBeTruthy();
  });

  it("keeps open offer terms focused during a background user refresh", async () => {
    const initial = userWithOffers([offer({})]);
    mocks.data = initial;
    const refreshed = {
      ...userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 20,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      ),
      campaignCredits: initial.campaignCredits,
    };
    const pendingUser = Promise.withResolvers<AuthenticatedUser | null>();
    await renderPanel();
    // The user is read once more after the offers were.
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const refreshButton = screen.getByRole("button", {
      name: "Refresh",
    });
    const termsButton = screen.getByRole("button", {
      name: "About credit offers",
    });
    termsButton.focus();
    fireEvent.click(termsButton);
    const terms = CREDITS_PAGE.offersTerms;
    expect(screen.getByText(terms)).toBeTruthy();
    const focusedElement = document.activeElement;
    expect(focusedElement).not.toBe(document.body);

    creditsAuth.fetchAuthenticatedUser.mockImplementationOnce(
      () => pendingUser.promise,
    );
    act(() => {
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.user(creditsAuth),
      });
    });
    await waitFor(() => {
      expect(refreshButton).toHaveProperty("disabled", true);
    });
    expect(screen.getByText(terms)).toBeTruthy();
    expect(document.activeElement).toBe(focusedElement);

    act(() => {
      pendingUser.resolve(refreshed);
    });
    expect(await screen.findByText("Personal · $80.00 left")).toBeTruthy();
    expect(screen.getByText(terms)).toBeTruthy();
    expect(document.activeElement).toBe(focusedElement);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  });
});

describe("CreditsSettingsPanel claiming offers", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const GRANT = 25;

  function listed(overrides: Partial<CreditOffer>): CreditOffer {
    return {
      id: "c1",
      name: "Launch offer",
      description: null,
      grantCredits: GRANT,
      startsAt: new Date(Date.now() - DAY_MS).toISOString(),
      endsAt: new Date(Date.now() + 5 * DAY_MS).toISOString(),
      claim: "none",
      remainingCredits: null,
      ...overrides,
    };
  }

  function claimed(offer: CreditOffer): CreditOffer {
    return { ...offer, claim: "active", remainingCredits: offer.grantCredits };
  }

  function userRecord(
    campaignCredits: AuthenticatedUserCampaignCredit[],
    teams: TraycerTeamSubscription[],
  ): AuthenticatedUser {
    return {
      ...userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 30,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        teams,
      ),
      campaignCredits,
    };
  }

  function rowNamed(name: string): HTMLElement {
    const row = screen
      .getAllByTestId("credits-offer-row")
      .find((candidate) => within(candidate).queryByText(name) !== null);
    if (row === undefined) {
      throw new Error(`No offer row named ${name}`);
    }
    return row;
  }

  beforeEach(() => {
    mocks.data = userRecord([], []);
    setMobileApp(false);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it("offers Claim on an unclaimed offer, a disabled Sold out on a full one, and hides a revoked or ended one", async () => {
    creditsAuth.listCreditOffers.mockResolvedValue({
      kind: "ok",
      offers: [
        listed({ id: "open", name: "Open offer" }),
        listed({ id: "full", name: "Full offer", claim: "sold_out" }),
        listed({ id: "gone", name: "Revoked offer", claim: "revoked" }),
        listed({
          id: "old",
          name: "Ended offer",
          endsAt: new Date(Date.now() - 60 * 1000).toISOString(),
        }),
      ],
    });

    await renderPanel();

    await screen.findByText("Open offer");
    expect(
      within(rowNamed("Open offer")).getByRole("button", {
        name: CREDITS_PAGE.offerClaim,
      }),
    ).toHaveProperty("disabled", false);
    expect(
      within(rowNamed("Full offer")).getByRole("button", {
        name: CREDITS_PAGE.offerSoldOut,
      }),
    ).toHaveProperty("disabled", true);
    expect(screen.queryByText("Revoked offer")).toBeNull();
    expect(screen.queryByText("Ended offer")).toBeNull();
  });

  function balanceWith(
    offers: (CreditOffer & Pick<AuthenticatedUserCampaignCredit, "offerId">)[],
  ): AuthenticatedUser {
    const credits = offers.map(
      ({
        id,
        offerId,
        name,
        description,
        grantCredits,
        remainingCredits,
        endsAt,
      }) => ({
        campaignId: id,
        ...(offerId === undefined ? {} : { offerId }),
        name,
        description,
        grantCredits,
        remainingCredits: remainingCredits ?? grantCredits,
        endsAt,
      }),
    );
    const left = credits.reduce(
      (sum, credit) => sum + credit.remainingCredits,
      0,
    );
    return {
      ...userRecord(credits, []),
      creditLeft: {
        total: 70 + left,
        lines: [
          {
            pays: "model",
            left,
            low: false,
            parts: credits.map((credit) => ({
              source: "offer",
              name: credit.name,
              left: credit.remainingCredits,
              endsAt: credit.endsAt,
              renewsAt: null,
            })),
          },
          {
            pays: "any",
            left: 70,
            low: false,
            parts: [
              {
                source: "plan",
                name: null,
                left: 70,
                endsAt: null,
                renewsAt: null,
              },
            ],
          },
        ],
      },
    };
  }

  /** The list was read before the panel opened, so only the user is read. */
  async function renderWithList(offers: CreditOffer[]) {
    queryClient.setQueryDefaults(
      authQueryKeys.creditOffers(creditsAuth, "u1"),
      {
        staleTime: Infinity,
      },
    );
    queryClient.setQueryData(
      authQueryKeys.creditOffers(creditsAuth, "u1"),
      offers,
    );
    return renderPanel();
  }

  function splitOffer() {
    const main = claimed(listed({}));
    const part = claimed(
      listed({ id: "c2", name: "Launch bonus", grantCredits: 6 }),
    );
    return { main, part };
  }

  it.each([
    { mainHeld: false, total: "$76.00", amounts: ["$6.00"] },
    { mainHeld: true, total: "$101.00", amounts: ["$25.00", "$6.00"] },
  ])(
    "shows each credit of a split offer once (main credit held: $mainHeld)",
    async ({ mainHeld, total, amounts }) => {
      const { main, part } = splitOffer();
      const linked = { ...part, offerId: main.id };
      const credits = mainHeld ? [main, linked] : [linked];
      mocks.data = balanceWith(credits);
      await renderWithList([main]);

      expect(screen.queryByText("Updating…")).toBeNull();
      expect(
        within(screen.getByTestId("credit-left")).getByText(total),
      ).toBeTruthy();
      expect(screen.getAllByTestId("credits-offer-row")).toHaveLength(
        credits.length,
      );
      for (const credit of credits) {
        expect(within(rowNamed(credit.name)).getByText("Claimed")).toBeTruthy();
      }
      const shown = document.body.textContent.match(/\$\d+\.\d{2}/g) ?? [];
      for (const amount of amounts) {
        expect(shown.filter((value) => value === amount)).toHaveLength(1);
      }
    },
  );

  it("hides the remaining part when the listed offer is revoked", async () => {
    const { main, part } = splitOffer();
    mocks.data = balanceWith([{ ...part, offerId: main.id }]);
    await renderWithList([{ ...main, claim: "revoked", remainingCredits: 0 }]);
    expect(screen.queryByTestId("credits-offer-row")).toBeNull();
    expect(screen.getByText("Updating…")).toBeTruthy();
  });

  it("matches an unsplit credit by its own campaign id", async () => {
    const launch = claimed(listed({}));
    mocks.data = balanceWith([launch]);
    await renderWithList([launch]);
    expect(screen.getByText("$95.00")).toBeTruthy();
    expect(
      within(screen.getByTestId("credits-offer-row")).getByText("Claimed"),
    ).toBeTruthy();
  });

  it("keeps a separate listed claim when an older record lacks the part's offerId", async () => {
    const { main, part } = splitOffer();
    mocks.data = balanceWith([part]);
    await renderWithList([main]);
    expect(screen.getByText("Updating…")).toBeTruthy();
    expect(within(rowNamed(part.name)).getByText("Claimed")).toBeTruthy();
    expect(
      within(rowNamed(main.name)).getByTestId("credits-offer-remaining")
        .textContent,
    ).toBe("$25.00");
  });

  it.each(["slow", "failed", "stalled"])(
    "hides a revoked claim during a %s user read",
    async (mode) => {
      vi.useFakeTimers();
      const launch = claimed(listed({}));
      mocks.data = balanceWith([launch]);
      const pending = Promise.withResolvers<AuthenticatedUser | null>();
      creditsAuth.fetchAuthenticatedUser.mockResolvedValueOnce(mocks.data);
      if (mode === "failed") {
        creditsAuth.fetchAuthenticatedUser
          .mockRejectedValueOnce(new Error("offline"))
          .mockResolvedValueOnce(balanceWith([]));
      } else {
        creditsAuth.fetchAuthenticatedUser.mockReturnValueOnce(pending.promise);
      }
      await renderWithList([
        { ...launch, claim: "revoked", remainingCredits: 0 },
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(mode === "stalled" ? 14999 : 999);
      });
      const waiting =
        mode === "failed"
          ? screen.getByTestId("credits-error").textContent
          : screen.getByTestId("credit-left").textContent;
      expect(waiting).toContain(
        mode === "failed"
          ? "Couldn't read your credits."
          : "Your personal creditUpdating…",
      );
      expect(screen.queryByTestId("credits-offer-row")).toBeNull();
      if (mode === "slow") {
        pending.resolve(balanceWith([]));
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(
        screen.getByText(mode === "stalled" ? "$95.00" : "$70.00"),
      ).toBeTruthy();
      expect(screen.queryByTestId("credits-offer-row")).toBeNull();
    },
  );

  it("cancels the next user read on leaving the panel", async () => {
    vi.useFakeTimers();
    mocks.data = balanceWith([]);
    const view = await renderWithList([claimed(listed({}))]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    view.unmount();
    await vi.advanceTimersByTimeAsync(15000);
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2);
  });

  it("reaches the funded total after the post-claim list refresh fails", async () => {
    vi.useFakeTimers();
    const open = listed({});
    const active = claimed(open);
    mocks.data = balanceWith([]);
    creditsAuth.claimCreditOffer.mockResolvedValue({
      kind: "ok",
      offer: active,
    });
    creditsAuth.listCreditOffers.mockRejectedValue(new Error("offline"));
    creditsAuth.fetchAuthenticatedUser
      .mockResolvedValueOnce(mocks.data)
      .mockResolvedValueOnce(mocks.data)
      .mockResolvedValue(balanceWith([active]));
    await renderWithList([open]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    fireEvent.click(screen.getByRole("button", { name: "Claim" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(creditsAuth.listCreditOffers).toHaveBeenCalledTimes(1);
    expect(screen.getByText("$95.00")).toBeTruthy();
    expect(rowNamed(active.name).textContent).toContain("Claimed");
  });

  it.each([true, false])(
    "withholds the total until the claimed offer arrives or reads run out (arrives: %s)",
    async (arrives) => {
      vi.useFakeTimers();
      const launch = listed({ claim: "active", remainingCredits: 12.5 });
      const second = claimed(listed({ id: "c2", name: "Second offer" }));
      mocks.data = balanceWith([launch]);
      creditsAuth.fetchAuthenticatedUser
        .mockResolvedValueOnce(mocks.data)
        .mockResolvedValueOnce(mocks.data)
        .mockResolvedValue(balanceWith(arrives ? [launch, second] : [launch]));
      await renderWithList([launch, second]);
      expect(screen.getByText("Updating…")).toBeTruthy();
      expect(screen.queryByText("$82.50")).toBeNull();
      const recorded = rowNamed(launch.name);
      expect(within(recorded).getByText("Claimed")).toBeTruthy();
      expect(recorded.textContent).not.toContain("$");
      expect(screen.queryByText("Only for model use")).toBeNull();
      expect(
        within(rowNamed(second.name)).getByTestId("credits-offer-remaining")
          .textContent,
      ).toBe("$25.00");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
      });
      expect(screen.queryByText("Updating…")).toBeNull();
      expect(screen.getByText(arrives ? "$107.50" : "$82.50")).toBeTruthy();
      expect(rowNamed(second.name).textContent).toContain(
        arrives ? "Claimed" : "$25.00",
      );
    },
  );

  it.each(
    BUYING_CASES.flatMap((buyingCase) => [
      {
        buyingCase,
        app: buyingCase.name,
        title: "$10 launch credit",
        description: "Get $10 today",
      },
      {
        buyingCase,
        app: buyingCase.name,
        title: "$.50 launch credit",
        description: "Save $$$",
      },
    ]),
  )(
    "handles $title in the balance and both offer rows on $app",
    async ({ buyingCase, title, description }) => {
      mocks.storefront = enterBuyingCase(buyingCase);
      const mobile = buyingCase.platform !== null;
      const priced = claimed(
        listed({
          name: title,
          description,
          grantCredits: 10,
        }),
      );
      const open = listed({
        id: "open",
        name: priced.name,
        description: priced.description,
        grantCredits: 10,
      });
      const plain = claimed(listed({ id: "ordinary", name: "Weekend" }));
      mocks.data = balanceWith([priced, plain]);
      await renderWithList([priced, open, plain]);
      const detail = screen.getByTestId("credit-left").textContent;
      expect(detail).toContain("Weekend");
      expect(rowNamed("Weekend").textContent).toContain("Claimed");
      const name = mobile ? "Credit offer" : priced.name;
      const rows = screen
        .getAllByTestId("credits-offer-row")
        .filter((row) => within(row).queryByText(name));
      expect(
        rows
          .map((row) => within(row).getByText(/^Claim(ed)?$/).textContent)
          .sort(),
      ).toEqual(["Claim", "Claimed"]);
      expect(detail).toContain(mobile ? "offer, ends in" : priced.name);
      if (mobile) {
        expect(document.body.textContent).not.toMatch(/\$|launch credit|Save /);
      } else {
        expect(screen.getAllByText(description)).toHaveLength(2);
      }
    },
  );

  it("claims an offer: the button waits while pending, then the row reads as claimed and the list is refetched", async () => {
    const offer = listed({});
    let current = offer;
    let finishClaim: (result: ClaimCreditOfferFetchResult) => void = () => {};
    creditsAuth.listCreditOffers.mockImplementation(() =>
      Promise.resolve({ kind: "ok", offers: [current] }),
    );
    creditsAuth.claimCreditOffer.mockImplementation(
      () =>
        new Promise<ClaimCreditOfferFetchResult>((resolve) => {
          finishClaim = resolve;
        }),
    );

    await renderPanel();
    const claimButton = await screen.findByRole("button", {
      name: CREDITS_PAGE.offerClaim,
    });
    expect(creditsAuth.listCreditOffers).toHaveBeenCalledTimes(1);
    fireEvent.click(claimButton);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: CREDITS_PAGE.offerClaim }),
      ).toHaveProperty("disabled", true);
    });
    expect(creditsAuth.claimCreditOffer).toHaveBeenCalledWith("c1");

    current = claimed(offer);
    finishClaim({ kind: "ok", offer: current });

    expect(await screen.findByTestId("credits-offer-grant")).toHaveProperty(
      "textContent",
      CREDITS_PAGE.offerGrant("$25.00"),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: CREDITS_PAGE.offerClaim }),
      ).toBeNull(),
    );
    await waitFor(() => {
      expect(creditsAuth.listCreditOffers).toHaveBeenCalledTimes(2);
    });
    expect(mocks.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("keeps the claimed offer when an older list read answers before invalidation", async () => {
    const offer = listed({});
    const claimedOffer = claimed(offer);
    const olderList = Promise.withResolvers<ListCreditOffersFetchResult>();
    const oldListSettled = Promise.withResolvers<void>();
    const invalidationEntered = Promise.withResolvers<void>();
    const releaseInvalidation = Promise.withResolvers<void>();
    creditsAuth.listCreditOffers
      .mockImplementationOnce(() =>
        olderList.promise.then((answer) => {
          oldListSettled.resolve();
          return answer;
        }),
      )
      .mockResolvedValue({ kind: "ok", offers: [claimedOffer] });
    creditsAuth.claimCreditOffer.mockResolvedValue({
      kind: "ok",
      offer: claimedOffer,
    });
    const offerKey = authQueryKeys.creditOffers(creditsAuth, "u1");
    queryClient.setQueryData(offerKey, [offer], { updatedAt: 1 });
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    vi.spyOn(queryClient, "invalidateQueries").mockImplementation(
      async (filters, options) => {
        if (filters?.queryKey?.[1] === "credit-offers") {
          invalidationEntered.resolve();
          await releaseInvalidation.promise;
        }
        return invalidate(filters, options);
      },
    );

    await renderPanel();
    const claimButton = await screen.findByRole("button", {
      name: CREDITS_PAGE.offerClaim,
    });
    await waitFor(() =>
      expect(queryClient.isFetching({ queryKey: offerKey, exact: true })).toBe(
        1,
      ),
    );
    expect(creditsAuth.listCreditOffers).toHaveBeenCalledTimes(1);
    fireEvent.click(claimButton);
    await invalidationEntered.promise;

    await act(async () => {
      olderList.resolve({ kind: "ok", offers: [offer] });
      await olderList.promise;
      await oldListSettled.promise;
    });
    expect(queryClient.getQueryData(offerKey)).toEqual([claimedOffer]);

    releaseInvalidation.resolve();
    expect(await screen.findByTestId("credits-offer-grant")).toHaveProperty(
      "textContent",
      CREDITS_PAGE.offerGrant("$25.00"),
    );
  });

  it("treats an already-claimed answer as no failure and refetches the list", async () => {
    creditsAuth.listCreditOffers.mockResolvedValue({
      kind: "ok",
      offers: [listed({})],
    });
    creditsAuth.claimCreditOffer.mockResolvedValue({ kind: "conflict" });

    await renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: CREDITS_PAGE.offerClaim }),
    );

    await waitFor(() => {
      expect(creditsAuth.listCreditOffers).toHaveBeenCalledTimes(2);
    });
    expect(mocks.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("toasts why an unavailable offer cannot be claimed", async () => {
    creditsAuth.listCreditOffers.mockResolvedValue({
      kind: "ok",
      offers: [listed({})],
    });
    creditsAuth.claimCreditOffer.mockResolvedValue({
      kind: "unavailable",
      reason: "sold-out",
    });

    await renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: CREDITS_PAGE.offerClaim }),
    );

    await waitFor(() => {
      expect(mocks.toastFromAuthError).toHaveBeenCalledTimes(1);
    });
    const [error, fallback] = mocks.toastFromAuthError.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : null).toBe(
      CREDITS_PAGE.claimSoldOut,
    );
    expect(fallback).toBe(CREDITS_PAGE.claimFailed);
  });
});

it.each(
  ["personal plan renewal", "team budget reset", "shared offer expiry"].flatMap(
    (change) => [true, false].map((moved) => ({ change, moved })),
  ),
)(
  "reads at $change and retries only a stale date (advanced: $moved)",
  async ({ change, moved }) => {
    vi.useFakeTimers();
    vi.setSystemTime(Math.max(Date.now(), sampledMinuteNow()));
    const changesAt = new Date(Date.now() + 10000).toISOString();
    const read = vi.fn(() => Promise.resolve(25));
    function Balance() {
      const { data: left } = useQuery(
        queryOptions({
          queryKey: authQueryKeys.user(creditsAuth),
          initialData: 20,
          staleTime: Infinity,
          queryFn: read,
        }),
      );
      const at =
        moved && left === 25
          ? new Date(Date.parse(changesAt) + 86400000).toISOString()
          : changesAt;
      const shared: AuthenticatedUserCreditLeft = {
        total: trialLine.left,
        lines: [
          {
            ...trialLine,
            parts: [
              {
                ...trialLine.parts[0],
                source: "offer",
                name: "Launch",
                endsAt: at,
              },
            ],
          },
        ],
      };
      return (
        <CreditLeftView
          personalTitle="Credit left"
          updating={false}
          account={
            change === "personal plan renewal"
              ? {
                  kind: "personal",
                  creditLeft: {
                    total: left,
                    lines: [
                      {
                        pays: "any",
                        low: false,
                        left,
                        parts: [
                          {
                            source: "plan",
                            name: null,
                            left,
                            renewsAt: at,
                            endsAt: null,
                          },
                        ],
                      },
                    ],
                  },
                }
              : {
                  kind: "member",
                  teamName: "acme",
                  creditLeft: {
                    ...teamCreditLeft[0],
                    total: left,
                    account:
                      change === "shared offer expiry" ? shared : undefined,
                    budget: {
                      left: left - 20,
                      of: 5,
                      low: left === 20,
                      renewsAt:
                        change === "team budget reset"
                          ? at
                          : teamCreditLeft[0].budget.renewsAt,
                    },
                  },
                }
          }
        />
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Balance />
      </QueryClientProvider>,
    );
    expect(read).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(screen.getByText("$25.00")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(read).toHaveBeenCalledTimes(moved ? 1 : 2);
  },
);

it.each(BUYING_CASES)(
  "names a credit bundle, and an offer whose name holds a number, on $name only outside an installed app",
  (buyingCase) => {
    enterBuyingCase(buyingCase);
    onTestFinished(leaveBuyingCase);
    const part = (source: "bundle" | "offer", name: string) => ({
      source,
      name,
      left: 5,
      endsAt: null,
      renewsAt: null,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <CreditLeftView
          personalTitle="Credit left"
          updating={false}
          account={{
            kind: "personal",
            creditLeft: {
              total: 15,
              lines: [
                {
                  pays: "any",
                  left: 15,
                  low: false,
                  parts: [
                    part("bundle", "Starter pack"),
                    part("offer", "Weekend 50"),
                    part("offer", "Launch week"),
                  ],
                },
              ],
            },
          }}
        />
      </QueryClientProvider>,
    );

    const text = screen.getByTestId("credit-left").textContent;
    const installed = buyingCase.platform !== null;
    expect(text).toContain("Launch week");
    expect(text.includes("Starter pack")).toBe(!installed);
    expect(text.includes("Weekend 50")).toBe(!installed);
  },
);
