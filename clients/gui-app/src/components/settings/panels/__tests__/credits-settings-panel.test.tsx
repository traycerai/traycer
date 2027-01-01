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
  QueryClient,
  QueryClientProvider,
  useQuery,
  queryOptions,
} from "@tanstack/react-query";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tooltipTextFor } from "@/components/ui/__tests__/tooltip-probe";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { setMobileApp } from "@/lib/mobile-app";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sampledMinuteNow } from "@/lib/relative-time";
import { authQueryKeys } from "@/lib/query-keys";
import { CreditLeftView } from "../credit-left-views";
import { CREDITS_PAGE } from "../credits-settings.definitions";

const mocks = vi.hoisted(() => ({
  data: null as AuthenticatedUser | null,
  isPending: false,
  isError: false,
  isFetching: false,
  refetch: vi.fn<() => Promise<{ data: AuthenticatedUser | null }>>(),
  openLink: vi.fn(() => Promise.resolve()),
  auth: {
    listCreditOffers:
      vi.fn<(signal: AbortSignal) => Promise<ListCreditOffersFetchResult>>(),
    claimCreditOffer:
      vi.fn<(campaignId: string) => Promise<ClaimCreditOfferFetchResult>>(),
  },
  toastFromAuthError: vi.fn<(error: unknown, fallback: string) => void>(),
}));

vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useAuthService: () => mocks.auth,
}));

vi.mock("@/lib/auth-error-toast", () => ({
  toastFromAuthError: mocks.toastFromAuthError,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => mocks.openLink,
}));

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: mocks.data,
    isPending: mocks.isPending,
    isError: mocks.isError,
    isFetching: mocks.isFetching,
    refetch: mocks.refetch,
  }),
}));

vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));

const billingAdmin = vi.hoisted(() =>
  vi.fn<(id: string | null) => boolean>(() => false),
);
vi.mock("@/hooks/sandboxes/use-team-billing-admin", () => ({
  useTeamBillingAdmin: billingAdmin,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
}));

import { CreditsSettingsPanel } from "../credits-settings-panel";

let queryClient: QueryClient;

function renderPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mocks.refetch
    .mockReset()
    .mockImplementation(() => Promise.resolve({ data: mocks.data }));
  mocks.auth.listCreditOffers.mockReset();
  mocks.auth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  mocks.auth.claimCreditOffer.mockReset();
  mocks.toastFromAuthError.mockReset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      [],
    );
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
});

describe("CreditsSettingsPanel", () => {
  beforeEach(() => {
    mocks.data = null;
    mocks.isPending = false;
    mocks.isError = false;
    mocks.isFetching = false;
    mocks.openLink.mockClear();
    setMobileApp(false);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it("switches from the personal lines to the selected team's seat and budget", () => {
    mocks.data = fundedUser;
    renderPanel();
    expect(screen.getByText("$88.00")).toBeTruthy();
    expect(screen.getByText("Only for model use")).toBeTruthy();
    expect(screen.getByText("For anything")).toBeTruthy();
    expect(screen.queryByTestId("credits-remaining")).toBeNull();

    act(() =>
      useAccountContextStore
        .getState()
        .setAccountContext({ type: "TEAM", teamId: "team-1" }),
    );
    expect(screen.getByText("Your credit in acme")).toBeTruthy();
    expect(screen.getByText("$23.00")).toBeTruthy();
    expect(screen.getByText("With your seat")).toBeTruthy();
    expect(
      screen.getByText(/^Of your \$15\.00 budget\. Starts again on /),
    ).toBeTruthy();
    expect(screen.queryByText("Only for model use")).toBeNull();
    expect(screen.queryByTestId("team-credit-left")).toBeNull();
  });

  it("shows the team's shared credit separately below the member's own total", () => {
    mocks.data = sharedUser;
    useAccountContextStore
      .getState()
      .setAccountContext({ type: "TEAM", teamId: "team-1" });
    renderPanel();
    expect(screen.getByText("$23.00")).toBeTruthy();
    const shared = within(screen.getByTestId("team-credit-left"));
    expect(shared.getByText("The team's shared credit")).toBeTruthy();
    expect(
      shared.getByText("Your own use of it is limited to your budget."),
    ).toBeTruthy();
    expect(shared.getByText("$9.00")).toBeTruthy();
    expect(shared.getByText("For anything")).toBeTruthy();
  });

  it("uses the selected team's bars when only personal credit lines are available", () => {
    mocks.data = {
      ...fundedUser,
      teamCreditLeft: undefined,
      teamSubscriptions: [teamSubscription(100)],
    };
    useAccountContextStore
      .getState()
      .setAccountContext({ type: "TEAM", teamId: "team-1" });
    renderPanel();
    const team = within(screen.getByTestId("credits-team"));
    expect(team.getByText("Your credit in acme")).toBeTruthy();
    expect(team.getByText("$0.00 / $100.00")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\$(70|88)\.00/);
  });

  it.each([true, false])(
    "distinguishes a zero budget from an unassigned seat (assigned: %s)",
    (assigned) => {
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
      useAccountContextStore
        .getState()
        .setAccountContext({ type: "TEAM", teamId: "team-1" });
      renderPanel();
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

  it("keeps both the amounts and their explanations currency-free on installed mobile", () => {
    setMobileApp(true);
    mocks.data = fundedUser;
    renderPanel();
    const personal = screen.getByTestId("credit-left");
    expect(personal.textContent).toContain("88.00 credits");
    expect(personal.textContent).toContain("Trial, ends in");
    expect(personal.textContent).not.toContain("$");

    act(() =>
      useAccountContextStore
        .getState()
        .setAccountContext({ type: "TEAM", teamId: "team-1" }),
    );
    const member = screen.getByTestId("credit-left");
    expect(member.textContent).toContain("23.00 credits");
    expect(member.textContent).toContain("Of your 15.00 budget.");
    expect(member.textContent).not.toContain("$");
  });

  it("shows $0.00 left outside offers and Add credits at a zero balance, with the subtitle once", () => {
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

    renderPanel();

    expect(screen.getByTestId("credits-ready").textContent).toBe(
      "$0.00 left outside offersAdd credits",
    );
    expect(screen.getAllByText(CREDITS_PAGE.description)).toHaveLength(1);
  });

  it("counts credits, not dollars, in the installed app, with no Add credits", () => {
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

    renderPanel();

    expect(screen.getByTestId("credits-remaining").textContent).toMatch(
      /^[\d,.]+ credits left outside offers$/,
    );
    expect(screen.queryByRole("button", { name: /Add credits/ })).toBeNull();
  });

  it("says the read failed, with Retry and the report link", () => {
    mocks.isError = true;

    renderPanel();

    const failure = screen.getByTestId("credits-error");
    expect(failure.textContent).toContain("Couldn't read your credits.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(/Couldn't load your credits/)).toBeNull();
  });

  it("renders the remaining balance at a positive credit amount", () => {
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

    renderPanel();

    expect(screen.getByTestId("credits-ready").textContent).toBe(
      "$70.00 left outside offersAdd credits",
    );
  });

  it.each([true, false])(
    "opens team billing with the available action (admin: %s)",
    (admin) => {
      billingAdmin.mockImplementation((id) => id === "team-1" && admin);
      mocks.data = fundedUser;
      useAuthStore.setState({
        shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
      });
      useAccountContextStore
        .getState()
        .setAccountContext({ type: "TEAM", teamId: "team-1" });
      renderPanel();
      fireEvent.click(
        screen.getByRole("button", {
          name: admin ? "Add credits" : "View team billing",
        }),
      );
      expect(mocks.openLink).toHaveBeenCalledWith(
        "https://traycer.ai/team/acme/billing",
        "account",
        expect.objectContaining({ type: "click" }),
      );
    },
  );

  it("opens the dashboard billing page as an account link", () => {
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

    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Add credits/ }));

    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/billing",
      "account",
      expect.objectContaining({ type: "click" }),
    );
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
    mocks.isPending = false;
    mocks.isError = false;
    mocks.isFetching = false;
    setMobileApp(false);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it("neither asks for nor shows offers in a team context", () => {
    mocks.data = {
      ...userWithOffers([offer({})]),
      teamSubscriptions: [teamSubscription(100)],
    };
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });

    renderPanel();

    expect(screen.getByTestId("credits-ready")).toBeTruthy();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
    expect(mocks.auth.listCreditOffers).not.toHaveBeenCalled();
  });

  it.each([undefined, []])(
    "renders no offers section when campaignCredits is %j",
    (campaignCredits) => {
      mocks.data = userWithOffers(campaignCredits);

      renderPanel();

      expect(screen.getByTestId("credits-ready")).toBeTruthy();
      expect(screen.queryByTestId("credits-offers")).toBeNull();
    },
  );

  it("removes an offer that ends while the panel stays open", () => {
    vi.useFakeTimers();
    try {
      mocks.data = userWithOffers([
        offer({ endsAt: new Date(Date.now() + 60_000).toISOString() }),
      ]);

      renderPanel();
      expect(screen.getByTestId("credits-offer-row")).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(2 * 60_000);
      });

      expect(screen.queryByTestId("credits-offers")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves out an offer that has already ended, and the section with it", () => {
    mocks.data = userWithOffers([
      offer({ endsAt: new Date(Date.now() - 60 * 1000).toISOString() }),
    ]);

    renderPanel();

    expect(screen.getByTestId("credits-ready")).toBeTruthy();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
  });

  it("lists each offer in dollars with its name, description and time left", () => {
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

    renderPanel();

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

  it("counts offers in credits, not dollars, in the installed app", () => {
    setMobileApp(true);
    mocks.data = userWithOffers([offer({})]);

    renderPanel();

    expect(screen.getByTestId("credits-offer-remaining").textContent).toBe(
      "12.50 credits",
    );
    expect(screen.getByTestId("credits-offer-grant").textContent).toBe(
      "of 25.00 credits",
    );
  });

  it("shows offer credit separately on a record without credit lines", () => {
    mocks.data = userWithOffers([offer({})]);

    renderPanel();

    expect(screen.getByTestId("credits-remaining").textContent).toBe(
      "$70.00 left outside offers",
    );
    expect(screen.getByTestId("credits-offer-remaining").textContent).toBe(
      "$12.50",
    );
  });

  it("explains the terms from the About credit offers button", () => {
    mocks.data = userWithOffers([offer({})]);

    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "About credit offers" }),
    );

    expect(screen.getByText(CREDITS_PAGE.offersTerms)).toBeTruthy();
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
    mocks.isPending = false;
    mocks.isError = false;
    mocks.isFetching = false;
    setMobileApp(false);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it("offers Claim on an unclaimed offer, a disabled Sold out on a full one, and hides a revoked or ended one", async () => {
    mocks.auth.listCreditOffers.mockResolvedValue({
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

    renderPanel();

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

  function renderWithList(offers: CreditOffer[]) {
    queryClient.setDefaultOptions({
      queries: { staleTime: Infinity, retry: false },
    });
    queryClient.setQueryData(
      authQueryKeys.creditOffers(mocks.auth, "u1"),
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
    ({ mainHeld, total, amounts }) => {
      const { main, part } = splitOffer();
      const linked = { ...part, offerId: main.id };
      const credits = mainHeld ? [main, linked] : [linked];
      mocks.data = balanceWith(credits);
      renderWithList([main]);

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

  it("hides the remaining part when the listed offer is revoked", () => {
    const { main, part } = splitOffer();
    mocks.data = balanceWith([{ ...part, offerId: main.id }]);
    renderWithList([{ ...main, claim: "revoked", remainingCredits: 0 }]);
    expect(screen.queryByTestId("credits-offer-row")).toBeNull();
    expect(screen.getByText("Updating…")).toBeTruthy();
  });

  it("matches an unsplit credit by its own campaign id", () => {
    const launch = claimed(listed({}));
    mocks.data = balanceWith([launch]);
    renderWithList([launch]);
    expect(screen.getByText("$95.00")).toBeTruthy();
    expect(
      within(screen.getByTestId("credits-offer-row")).getByText("Claimed"),
    ).toBeTruthy();
  });

  it("keeps a separate listed claim when an older record lacks the part's offerId", () => {
    const { main, part } = splitOffer();
    mocks.data = balanceWith([part]);
    renderWithList([main]);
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
      const pending = Promise.withResolvers<{
        data: AuthenticatedUser | null;
      }>();
      if (mode === "failed") {
        mocks.refetch
          .mockRejectedValueOnce(new Error("offline"))
          .mockImplementationOnce(() => {
            mocks.data = balanceWith([]);
            return Promise.resolve({ data: mocks.data });
          });
      } else mocks.refetch.mockReturnValueOnce(pending.promise);
      renderWithList([{ ...launch, claim: "revoked", remainingCredits: 0 }]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(mode === "stalled" ? 14999 : 999);
      });
      expect(screen.getByTestId("credit-left").textContent).toBe(
        "Credit leftUpdating…",
      );
      expect(screen.queryByTestId("credits-offer-row")).toBeNull();
      if (mode === "slow") {
        mocks.data = balanceWith([]);
        pending.resolve({ data: mocks.data });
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
    const view = renderWithList([claimed(listed({}))]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    view.unmount();
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

  it("reaches the funded total after the post-claim list refresh fails", async () => {
    vi.useFakeTimers();
    const open = listed({});
    const active = claimed(open);
    mocks.data = balanceWith([]);
    mocks.auth.claimCreditOffer.mockResolvedValue({
      kind: "ok",
      offer: active,
    });
    mocks.auth.listCreditOffers.mockRejectedValue(new Error("offline"));
    mocks.refetch
      .mockResolvedValueOnce({ data: mocks.data })
      .mockImplementation(() => {
        mocks.data = balanceWith([active]);
        return Promise.resolve({ data: mocks.data });
      });
    renderWithList([open]);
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
    expect(mocks.auth.listCreditOffers).toHaveBeenCalledTimes(1);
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
      mocks.refetch
        .mockResolvedValueOnce({ data: mocks.data })
        .mockImplementation(() => {
          if (arrives) mocks.data = balanceWith([launch, second]);
          return Promise.resolve({ data: mocks.data });
        });
      renderWithList([launch, second]);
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
    [true, false].flatMap((mobile) => [
      { mobile, title: "$10 launch credit", description: "Get $10 today" },
      { mobile, title: "$.50 launch credit", description: "Save $$$" },
    ]),
  )(
    "handles $title in the balance and both offer rows (installed mobile: $mobile)",
    ({ mobile, title, description }) => {
      setMobileApp(mobile);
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
      renderWithList([priced, open, plain]);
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
    mocks.auth.listCreditOffers.mockImplementation(() =>
      Promise.resolve({ kind: "ok", offers: [current] }),
    );
    mocks.auth.claimCreditOffer.mockImplementation(
      () =>
        new Promise<ClaimCreditOfferFetchResult>((resolve) => {
          finishClaim = resolve;
        }),
    );

    renderPanel();
    const claimButton = await screen.findByRole("button", {
      name: CREDITS_PAGE.offerClaim,
    });
    expect(mocks.auth.listCreditOffers).toHaveBeenCalledTimes(1);
    fireEvent.click(claimButton);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: CREDITS_PAGE.offerClaim }),
      ).toHaveProperty("disabled", true);
    });
    expect(mocks.auth.claimCreditOffer).toHaveBeenCalledWith("c1");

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
      expect(mocks.auth.listCreditOffers).toHaveBeenCalledTimes(2);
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
    mocks.auth.listCreditOffers
      .mockImplementationOnce(() =>
        olderList.promise.then((answer) => {
          oldListSettled.resolve();
          return answer;
        }),
      )
      .mockResolvedValue({ kind: "ok", offers: [claimedOffer] });
    mocks.auth.claimCreditOffer.mockResolvedValue({
      kind: "ok",
      offer: claimedOffer,
    });
    const offerKey = authQueryKeys.creditOffers(mocks.auth, "u1");
    queryClient.setQueryData(offerKey, [offer]);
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

    renderPanel();
    const claimButton = await screen.findByRole("button", {
      name: CREDITS_PAGE.offerClaim,
    });
    await waitFor(() =>
      expect(queryClient.isFetching({ queryKey: offerKey, exact: true })).toBe(
        1,
      ),
    );
    expect(mocks.auth.listCreditOffers).toHaveBeenCalledTimes(1);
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
    mocks.auth.listCreditOffers.mockResolvedValue({
      kind: "ok",
      offers: [listed({})],
    });
    mocks.auth.claimCreditOffer.mockResolvedValue({ kind: "conflict" });

    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: CREDITS_PAGE.offerClaim }),
    );

    await waitFor(() => {
      expect(mocks.auth.listCreditOffers).toHaveBeenCalledTimes(2);
    });
    expect(mocks.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("toasts why an unavailable offer cannot be claimed", async () => {
    mocks.auth.listCreditOffers.mockResolvedValue({
      kind: "ok",
      offers: [listed({})],
    });
    mocks.auth.claimCreditOffer.mockResolvedValue({
      kind: "unavailable",
      reason: "sold-out",
    });

    renderPanel();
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
          queryKey: authQueryKeys.user(mocks.auth),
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
