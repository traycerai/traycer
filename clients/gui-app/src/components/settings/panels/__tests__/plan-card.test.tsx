import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BillingPlanResponse,
  CurrentBillingPlan,
  NextBill,
} from "@traycer/protocol/auth/billing-plan";
import type {
  OpenBillingPortalFetchResult,
  ReadBillingPlanFetchResult,
} from "@traycer-clients/shared/auth/billing-plan";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../../__tests__/buying-cases";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  creditsDestination,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import {
  creditsAuth,
  CREDITS_INITIAL_SHAREABLE_TEAMS,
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

const INSTALLED_CASES = BUYING_CASES.filter((entry) => entry.platform !== null);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
const openLink = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLink,
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://traycer.ai/sign-in",
    appStorefront: null,
  }),
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {},
    useHostScopeFor: () =>
      hostScopeFixture({ activeHostId: "window-host", host: null }),
    usePersonalHostScope: () => hostScopeFixture({}),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({});
  return { useHostOptions: () => options };
});

const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const NEXT_AT = "2027-02-01T12:00:00.000Z";
const END_AT = "2027-03-15T12:00:00.000Z";
const NEXT_DAY = dayFormat.format(Date.parse(NEXT_AT));
const END_DAY = dayFormat.format(Date.parse(END_AT));
const PORTAL_URL = "https://billing.example.test/session/1";

const usd = (cents: number) => ({ cents, currency: "usd" });

const SYNC: CurrentBillingPlan = {
  kind: "current",
  name: "Sync",
  state: "active",
  total: usd(2400),
  interval: "month",
  discount: null,
  trialEndsAt: null,
  endsAt: null,
  changeable: true,
};

const BILL: NextBill = {
  kind: "bill",
  at: NEXT_AT,
  amountDue: usd(2400),
  planName: "Sync",
  interval: "month",
  seats: null,
  discount: null,
  accountCredit: null,
};

const OWNER: BillingPlanResponse = {
  role: "owner",
  plan: SYNC,
  seats: null,
  next: BILL,
  accountCredit: null,
  card: { onFile: true },
  trialAvailable: false,
};

const ADMIN: BillingPlanResponse = {
  ...OWNER,
  role: "admin",
  seats: { members: 1, empty: 0, billed: 1 },
};

const MEMBER: BillingPlanResponse = {
  role: "member",
  plan: SYNC,
  seats: { members: 2, empty: 0, billed: 2 },
  next: BILL,
  accountCredit: null,
  trialAvailable: false,
};

const FAILED_PLAN: CurrentBillingPlan = { ...SYNC, state: "payment-failed" };

const OWNER_BUTTONS = ["Manage plan", "Invoices", "Payment details"];
const STRIPE_BUTTONS = ["Invoices", "Payment details"];
const HIDDEN_LINE = "This plan can't be shown here. Contact support.";
const NEXT_LINE = `Next bill ${NEXT_DAY}, $24.00`;

let queryClient: QueryClient;

function mountPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
}

function answerPlan(plan: BillingPlanResponse): void {
  creditsAuth.readBillingPlan.mockResolvedValue({ kind: "ok", plan });
}

/** Personal for the reader's own answer, the team for an admin's or member's. */
function pickFor(plan: BillingPlanResponse): void {
  if (plan.role === "owner") pickPersonal();
  else pickTeam(ACME);
}

/** Every piece of text in the card, in the order it is read. */
function cardLines(card: HTMLElement): string[] {
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  const lines: string[] = [];
  while (walker.nextNode() !== null) {
    const text = walker.currentNode.textContent ?? "";
    if (text !== "") lines.push(text);
  }
  return lines;
}

function buttonNames(card: HTMLElement): string[] {
  return within(card)
    .queryAllByRole("button")
    .map((button) => button.textContent);
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

async function showCard(plan: BillingPlanResponse): Promise<HTMLElement> {
  answerPlan(plan);
  pickFor(plan);
  mountPanel();
  return screen.findByTestId("plan-card");
}

const settled = () => waitFor(() => expect(queryClient.isFetching()).toBe(0));

const planData = () =>
  queryClient
    .getQueryCache()
    .findAll({ queryKey: ["auth", "billing-plan"] })
    .map((query) => query.state.data)
    .filter((data) => data !== undefined);

beforeEach(() => {
  queryClient = makeCreditsQueryClient();
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
    userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 30,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [{ ...teamSubscription(0), seatAwaitingPayment: true }],
    ),
  );
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockResolvedValue({
    status: 200,
    text: JSON.stringify({
      organization: { id: ACME.teamId },
      bundleSummary: { bundleRemaining: 18.25 },
      isOrgAdmin: true,
    }),
  });
  creditsAuth.readBillingPlan.mockReset();
  creditsAuth.openBillingPortal.mockReset();
  creditsAuth.openBillingPortal.mockResolvedValue({
    kind: "ok",
    url: PORTAL_URL,
  });
  openLink.mockClear();
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      CREDITS_INITIAL_SHAREABLE_TEAMS,
    );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setMobileApp(false);
  leaveBuyingCase();
  setWebApp(false);
  useSettingsScopeStore.setState({ credits: null });
  vi.unstubAllGlobals();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

interface CardCase {
  readonly name: string;
  readonly answer: BillingPlanResponse;
  readonly lines: readonly string[];
  readonly buttons: readonly string[];
}

const OWNER_LINES = ["Plan", "Sync", "$24.00 per month"];

/** An owner's card: the lines under the price, then the links. */
function ownerCard(
  name: string,
  answer: BillingPlanResponse,
  under: readonly string[],
): CardCase {
  return {
    name,
    answer,
    lines: [...OWNER_LINES, ...under, ...OWNER_BUTTONS],
    buttons: OWNER_BUTTONS,
  };
}

/** A team admin's card, which differs from the owner's in its seat line. */
function adminCard(
  name: string,
  answer: BillingPlanResponse,
  seatLine: string,
): CardCase {
  return ownerCard(name, answer, [seatLine, NEXT_LINE]);
}

const CHANGE: NextBill = {
  ...BILL,
  kind: "change",
  planName: "Pro",
  seats: 2,
  interval: "year",
};

const PERCENT_OFF = { kind: "percent", percentOff: 20 } as const;
const AMOUNT_OFF = { kind: "amount", amountOff: usd(500) } as const;

/** No plan of a team pays for its seats. */
const NO_PLAN = {
  plan: { kind: "none" },
  seats: { members: 3, empty: 0, billed: null },
  next: null,
} as const;

const CARDS: readonly CardCase[] = [
  ownerCard("a personal plan", OWNER, [NEXT_LINE]),
  {
    name: "a person with no plan",
    answer: { ...OWNER, plan: { kind: "none" }, next: null },
    lines: ["Plan", "Free", ...STRIPE_BUTTONS],
    buttons: STRIPE_BUTTONS,
  },
  {
    name: "a team with no plan, for an admin",
    answer: { ...ADMIN, ...NO_PLAN },
    lines: ["Plan", "Free", ...OWNER_BUTTONS],
    buttons: OWNER_BUTTONS,
  },
  {
    name: "a team with no plan, for a member",
    answer: { ...MEMBER, ...NO_PLAN },
    lines: ["Plan", "Free"],
    buttons: [],
  },
  adminCard(
    "empty seats and a percent discount",
    {
      ...ADMIN,
      plan: { ...SYNC, discount: PERCENT_OFF },
      seats: { members: 1, empty: 2, billed: 3 },
      next: { ...BILL, discount: PERCENT_OFF },
    },
    "3 seats, 2 empty · 20% off",
  ),
  adminCard(
    "an amount discount",
    {
      ...ADMIN,
      plan: { ...SYNC, discount: AMOUNT_OFF },
      next: { ...BILL, discount: AMOUNT_OFF },
    },
    "1 seat · $5.00 off",
  ),
  adminCard(
    "seats paid for that differ from the people",
    { ...ADMIN, seats: { members: 3, empty: 1, billed: 5 } },
    "5 seats paid for, 3 members, 1 empty",
  ),
  adminCard("one seat", ADMIN, "1 seat"),
  ownerCard(
    "a trial",
    { ...OWNER, plan: { ...SYNC, state: "trial", trialEndsAt: END_AT } },
    [`Trial ends ${END_DAY}`, NEXT_LINE],
  ),
  ownerCard(
    "an ending plan",
    {
      ...OWNER,
      plan: { ...SYNC, state: "ending", endsAt: END_AT },
      next: null,
    },
    [`Ends ${END_DAY}`],
  ),
  {
    name: "a failed payment, for the owner",
    answer: { ...OWNER, plan: { ...FAILED_PLAN, endsAt: END_AT } },
    lines: [
      "The last payment failed. Update the card or pay the open invoice.",
      "Update payment",
      ...OWNER_LINES,
      `Ends ${END_DAY}`,
      NEXT_LINE,
      ...OWNER_BUTTONS,
    ],
    buttons: ["Update payment", ...OWNER_BUTTONS],
  },
  {
    name: "a failed payment, for an admin",
    answer: { ...ADMIN, plan: FAILED_PLAN },
    lines: [
      "The last payment failed. Update the card or pay the open invoice.",
      "Update payment",
      ...OWNER_LINES,
      "1 seat",
      NEXT_LINE,
      ...OWNER_BUTTONS,
    ],
    buttons: ["Update payment", ...OWNER_BUTTONS],
  },
  {
    name: "a failed payment, for a member",
    answer: { ...MEMBER, plan: FAILED_PLAN },
    lines: [
      "The last payment failed. An admin has to fix it.",
      ...OWNER_LINES,
      "2 seats",
      NEXT_LINE,
    ],
    buttons: [],
  },
  ownerCard(
    "a next bill paid in part by account credit",
    {
      ...OWNER,
      next: { ...BILL, amountDue: usd(1900), accountCredit: usd(500) },
      accountCredit: usd(500),
    },
    [`Next bill ${NEXT_DAY}, $19.00 after $5.00 account credit`],
  ),
  ownerCard(
    "a discount that starts with the next bill",
    {
      ...OWNER,
      next: { ...BILL, amountDue: usd(1920), discount: PERCENT_OFF },
    },
    [`Next bill ${NEXT_DAY}, $19.20 with 20% off`],
  ),
  ownerCard(
    "a discount that ends with the next bill",
    { ...OWNER, plan: { ...SYNC, discount: PERCENT_OFF } },
    ["20% off", `Next bill ${NEXT_DAY}, $24.00 without the 20% discount`],
  ),
  ownerCard(
    "another discount and account credit on a planned change",
    {
      ...OWNER,
      plan: { ...SYNC, discount: AMOUNT_OFF },
      next: {
        ...CHANGE,
        amountDue: usd(1420),
        discount: PERCENT_OFF,
        accountCredit: usd(500),
      },
      accountCredit: usd(500),
    },
    [
      "$5.00 off",
      `Next bill ${NEXT_DAY}, $14.20 with 20% off, after $5.00 account credit`,
      "Changes that day to Pro, 2 seats, yearly billing",
    ],
  ),
  ownerCard(
    "a next bill of zero",
    { ...OWNER, next: { ...BILL, amountDue: usd(0) } },
    [`Next bill ${NEXT_DAY}, $0.00`],
  ),
  {
    name: "a next bill that could not be read",
    answer: { ...OWNER, next: { kind: "unknown" } },
    lines: [
      ...OWNER_LINES,
      "Couldn't read the next bill.",
      "Retry",
      ...OWNER_BUTTONS,
    ],
    buttons: ["Retry", ...OWNER_BUTTONS],
  },
  ownerCard("no next bill", { ...OWNER, next: null }, []),
  ownerCard(
    "a planned change of plan, seats and interval",
    { ...OWNER, next: CHANGE },
    [NEXT_LINE, "Changes that day to Pro, 2 seats, yearly billing"],
  ),
  ownerCard(
    "a planned change where only the interval differs",
    {
      ...OWNER,
      next: { ...CHANGE, planName: "Sync", seats: null },
    },
    [NEXT_LINE, "Changes that day to yearly billing"],
  ),
  ownerCard(
    "account credit the next bill does not use",
    { ...OWNER, accountCredit: usd(500) },
    [NEXT_LINE, "$5.00 account credit for future bills"],
  ),
  ownerCard(
    "account credit the next bill uses a part of",
    {
      ...OWNER,
      next: { ...BILL, amountDue: usd(0), accountCredit: usd(2400) },
      accountCredit: usd(5000),
    },
    [
      `Next bill ${NEXT_DAY}, $0.00 after $24.00 account credit`,
      "$50.00 account credit for future bills",
    ],
  ),
  {
    name: "a hidden plan, for the owner",
    answer: { ...OWNER, plan: { kind: "hidden" }, next: null },
    lines: ["Plan", HIDDEN_LINE, ...STRIPE_BUTTONS],
    buttons: STRIPE_BUTTONS,
  },
  {
    name: "a hidden plan, for an admin",
    answer: { ...ADMIN, ...NO_PLAN, plan: { kind: "hidden" } },
    lines: ["Plan", HIDDEN_LINE, ...STRIPE_BUTTONS],
    buttons: STRIPE_BUTTONS,
  },
  {
    name: "a hidden plan, for a member",
    answer: { ...MEMBER, ...NO_PLAN, plan: { kind: "hidden" } },
    lines: ["Plan", HIDDEN_LINE],
    buttons: [],
  },
  ownerCard(
    "no saved card with a bill coming",
    { ...OWNER, card: { onFile: false } },
    [NEXT_LINE, "No saved card."],
  ),
  ownerCard(
    "no saved card with nothing to pay",
    {
      ...OWNER,
      card: { onFile: false },
      next: { ...BILL, amountDue: usd(0) },
    },
    [`Next bill ${NEXT_DAY}, $0.00`],
  ),
  ownerCard(
    "no saved card and no next bill",
    { ...OWNER, card: { onFile: false }, next: null },
    [],
  ),
  ownerCard("no answer about a card", { ...OWNER, card: undefined }, [
    NEXT_LINE,
  ]),
  {
    name: "a member",
    answer: MEMBER,
    lines: [...OWNER_LINES, "2 seats", NEXT_LINE],
    buttons: [],
  },
  {
    name: "a zero-decimal currency",
    answer: {
      ...OWNER,
      plan: { ...SYNC, total: { cents: 2400, currency: "jpy" } },
      next: { ...BILL, amountDue: { cents: 2400, currency: "jpy" } },
    },
    lines: [
      "Plan",
      "Sync",
      "¥2,400 per month",
      `Next bill ${NEXT_DAY}, ¥2,400`,
      ...OWNER_BUTTONS,
    ],
    buttons: OWNER_BUTTONS,
  },
];

describe("the Plan card's words", () => {
  it.each(CARDS)("shows $name", async ({ answer, lines, buttons }) => {
    const card = await showCard(answer);

    expect(cardLines(card)).toEqual(lines);
    expect(buttonNames(card)).toEqual(buttons);
  });

  it.each([
    {
      name: "a failed payment, for the owner",
      answer: {
        ...OWNER,
        plan: { ...FAILED_PLAN, discount: PERCENT_OFF },
        accountCredit: usd(500),
        card: { onFile: false },
      } satisfies BillingPlanResponse,
      lines: [
        "The last payment failed.",
        "Plan",
        "Sync",
        `Next bill ${NEXT_DAY}`,
      ],
    },
    {
      name: "a team with seats and a planned change",
      answer: {
        ...ADMIN,
        plan: { ...SYNC, state: "ending", endsAt: END_AT },
        next: CHANGE,
      } satisfies BillingPlanResponse,
      lines: ["Plan", "Sync", `Ends ${END_DAY}`, `Next bill ${NEXT_DAY}`],
    },
    {
      name: "a failed payment, for a member",
      answer: { ...MEMBER, plan: FAILED_PLAN } satisfies BillingPlanResponse,
      lines: [
        "The last payment failed. An admin has to fix it.",
        "Plan",
        "Sync",
        `Next bill ${NEXT_DAY}`,
      ],
    },
  ])(
    "names no amount and links nowhere in the installed app: $name",
    async ({ answer, lines }) => {
      setMobileApp(true);

      const card = await showCard(answer);

      expect(cardLines(card)).toEqual(lines);
      expect(buttonNames(card)).toEqual([]);
    },
  );

  it.each(INSTALLED_CASES)(
    "keeps Retry for an unread next bill in the installed app: $name",
    async (installed) => {
      enterBuyingCase(installed);

      const card = await showCard({ ...OWNER, next: { kind: "unknown" } });

      expect(cardLines(card)).toEqual([
        "Plan",
        "Sync",
        "Couldn't read the next bill.",
        "Retry",
      ]);
      expect(buttonNames(card)).toEqual(["Retry"]);
    },
  );

  it("reads again from the Retry of an unread next bill", async () => {
    await showCard({ ...OWNER, next: { kind: "unknown" } });
    answerPlan(OWNER);

    fireEvent.click(button("Retry"));

    expect(await screen.findByText(NEXT_LINE)).toBeTruthy();
    expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(2);
  });
});

describe("the plan and the credits", () => {
  const creditReads = () =>
    creditsAuth.fetchAuthenticatedUser.mock.calls.length +
    creditsAuth.teamTransport.mock.calls.length +
    creditsAuth.listEnvironments.mock.calls.length;

  it("keeps the credits when the plan read fails, and its Retry reads the plan alone", async () => {
    creditsAuth.readBillingPlan.mockResolvedValue({ kind: "network-error" });
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("plan-error");
    expect(cardLines(problem)).toEqual(["Couldn't read this plan.", "Retry"]);
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    await settled();
    const before = creditReads();
    answerPlan(ADMIN);
    fireEvent.click(within(problem).getByRole("button", { name: "Retry" }));

    expect(await screen.findByTestId("plan-card")).toBeTruthy();
    expect(creditReads()).toBe(before);
  });

  it("takes the last answer away when a later read fails", async () => {
    await showCard(ADMIN);
    creditsAuth.readBillingPlan.mockResolvedValue({ kind: "network-error" });

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(await screen.findByTestId("plan-error")).toBeTruthy();
    expect(screen.queryByTestId("plan-card")).toBeNull();
  });

  it("keeps the credits while the plan read has not answered", async () => {
    creditsAuth.readBillingPlan.mockReturnValue(
      Promise.withResolvers<ReadBillingPlanFetchResult>().promise,
    );
    mountPanel();

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(cardLines(screen.getByTestId("plan-loading"))).toContain(
      "Loading plan…",
    );
  });

  it("keeps the plan when the credits fail", async () => {
    creditsAuth.teamTransport.mockResolvedValue({ status: 503, text: "" });

    const card = await showCard(ADMIN);

    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(cardLines(card)).toContain("Sync");
  });

  it("shows the plan while the credits have not answered", async () => {
    creditsAuth.teamTransport.mockReturnValue(
      Promise.withResolvers<{ status: number; text: string }>().promise,
    );

    const card = await showCard(ADMIN);

    expect(screen.getByTestId("credits-loading")).toBeTruthy();
    expect(cardLines(card)).toContain("Sync");
  });

  it("shows no card and no error on a server without the read", async () => {
    creditsAuth.readBillingPlan.mockResolvedValue({ kind: "unsupported" });
    mountPanel();

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    await waitFor(() =>
      expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(1),
    );
    await settled();
    expect(screen.queryByTestId(/^plan-/)).toBeNull();
    expect(screen.queryByText(/plan/i)).toBeNull();
  });

  it("says a team the person is not in, and Retry reads the environment list too", async () => {
    creditsAuth.readBillingPlan.mockResolvedValue({ kind: "no-access" });
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("plan-error");
    expect(cardLines(problem)).toEqual([
      "You don't have access to acme.",
      "Retry",
    ]);
    await settled();
    const listReads = creditsAuth.listEnvironments.mock.calls.length;
    fireEvent.click(within(problem).getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(creditsAuth.listEnvironments).toHaveBeenCalledTimes(listReads + 1),
    );
  });

  it.each([
    {
      name: "the window is focused",
      trigger: () => window.dispatchEvent(new Event("focus")),
    },
    {
      name: "Refresh is pressed",
      trigger: () => fireEvent.click(button("Refresh")),
    },
  ])("reads the plan again when $name", async ({ trigger }) => {
    await showCard(OWNER);
    await settled();
    answerPlan({ ...OWNER, plan: { ...SYNC, name: "Pro" } });

    act(() => {
      trigger();
    });

    expect(await screen.findByText("Pro")).toBeTruthy();
    expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(2);
  });
});

describe("the plan read when the person comes back", () => {
  it("starts afresh, past a read that began before", async () => {
    await showCard(OWNER);
    await settled();
    const before = Promise.withResolvers<ReadBillingPlanFetchResult>();
    creditsAuth.readBillingPlan.mockReturnValueOnce(before.promise);
    fireEvent.click(button("Refresh"));
    await waitFor(() =>
      expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(2),
    );
    answerPlan({ ...OWNER, plan: { ...SYNC, name: "Pro" } });

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {
      before.resolve({ kind: "ok", plan: OWNER });
      await before.promise;
    });

    expect(await screen.findByText("Pro")).toBeTruthy();
    expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(3);
  });

  it("reads again past a first read that has not answered, and shows only the new plan", async () => {
    const first = Promise.withResolvers<ReadBillingPlanFetchResult>();
    const second = Promise.withResolvers<ReadBillingPlanFetchResult>();
    creditsAuth.readBillingPlan
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    pickFor(OWNER);
    mountPanel();
    await waitFor(() =>
      expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(1),
    );

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      first.resolve({ kind: "ok", plan: OWNER });
      await first.promise;
    });
    expect(screen.queryByText("Sync")).toBeNull();

    await act(async () => {
      second.resolve({
        kind: "ok",
        plan: { ...OWNER, plan: { ...SYNC, name: "Pro" } },
      });
      await second.promise;
    });

    expect(await screen.findByText("Pro")).toBeTruthy();
    expect(screen.queryByText("Sync")).toBeNull();
  });

  it("reads once where one return shows as a visible page and a focus", async () => {
    await showCard(OWNER);
    await settled();

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await settled();

    expect(creditsAuth.readBillingPlan).toHaveBeenCalledTimes(2);
  });
});

it("shows no plan of the picked team on a page opened for a team the list lacks", async () => {
  await showCard(ADMIN);
  await settled();

  act(() =>
    useSettingsScopeStore.setState({
      credits: creditsDestination({ type: "TEAM", teamId: BETA.teamId }, null),
    }),
  );

  expect(await screen.findByTestId("credits-error")).toBeTruthy();
  expect(screen.queryByTestId(/^plan-/)).toBeNull();
  expect(planData()).toEqual([]);
});

describe("a role that changes", () => {
  it("drops the links and the admin's answer once the answer says member", async () => {
    await showCard(ADMIN);
    answerPlan(MEMBER);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() =>
      expect(buttonNames(screen.getByTestId("plan-card"))).toEqual([]),
    );
    expect(planData()).toEqual([{ kind: "ok", plan: MEMBER }]);
  });

  it("drops the admin's answer when the environment list changes the role", async () => {
    await showCard(ADMIN);
    await settled();
    const held = Promise.withResolvers<ReadBillingPlanFetchResult>();
    creditsAuth.readBillingPlan.mockReturnValue(held.promise);
    creditsAuth.summaryTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        version: 1,
        summaries: [
          {
            environmentId: "env-personal",
            hostCount: 0,
            effectiveRole: "owner",
            memberCount: null,
          },
          {
            environmentId: ACME.environmentId,
            hostCount: 0,
            effectiveRole: "viewer",
            memberCount: 2,
          },
        ],
      }),
    });

    act(() => {
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[1] !== "billing-plan",
      });
    });

    expect(await screen.findByTestId("plan-loading")).toBeTruthy();
    await waitFor(() => expect(planData()).toEqual([]));
    await act(async () => {
      held.resolve({ kind: "ok", plan: MEMBER });
      await held.promise;
    });
    expect(await screen.findByTestId("plan-card")).toBeTruthy();
    expect(planData()).toEqual([{ kind: "ok", plan: MEMBER }]);
  });
});

interface Leaving {
  readonly how: string;
  readonly leave: (unmount: () => void) => void;
}

const PICKS_ANOTHER: Leaving = {
  how: "another account is picked",
  leave: () => act(() => pickPersonal()),
};
const LEAVING: readonly Leaving[] = [
  PICKS_ANOTHER,
  { how: "the page is closed", leave: (unmount) => unmount() },
];

describe("an answer that arrives after the person left", () => {
  it.each(LEAVING)("never shows a late plan once $how", async ({ leave }) => {
    const team = Promise.withResolvers<ReadBillingPlanFetchResult>();
    const own = Promise.withResolvers<ReadBillingPlanFetchResult>();
    creditsAuth.readBillingPlan.mockImplementation((account) =>
      account === ACME.teamId ? team.promise : own.promise,
    );
    pickTeam(ACME);
    const panel = mountPanel();
    await waitFor(() =>
      expect(creditsAuth.readBillingPlan).toHaveBeenCalledWith(
        ACME.teamId,
        expect.any(AbortSignal),
      ),
    );

    leave(panel.unmount);
    await act(async () => {
      team.resolve({
        kind: "ok",
        plan: { ...ADMIN, plan: { ...SYNC, name: "Late" } },
      });
      await team.promise;
    });

    expect(screen.queryByText("Late")).toBeNull();
    expect(screen.queryByTestId("plan-card")).toBeNull();
    expect(planData()).toEqual([]);
  });

  async function pressInvoicesThen(
    leave: (unmount: () => void) => void,
    outcome: OpenBillingPortalFetchResult,
  ): Promise<void> {
    const asked = Promise.withResolvers<OpenBillingPortalFetchResult>();
    creditsAuth.openBillingPortal.mockReturnValue(asked.promise);
    answerPlan(ADMIN);
    pickTeam(ACME);
    const panel = mountPanel();
    await screen.findByTestId("plan-card");
    fireEvent.click(button("Invoices"));
    await waitFor(() =>
      expect(creditsAuth.openBillingPortal).toHaveBeenCalledTimes(1),
    );
    answerPlan(OWNER);

    leave(panel.unmount);
    await act(async () => {
      asked.resolve(outcome);
      await asked.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  }

  it.each([
    ...LEAVING,
    {
      how: "the sign-in ends, before the card is gone",
      leave: () => {
        creditsAuth.signIn = {};
      },
    },
  ])("opens nothing once $how", async ({ leave }) => {
    await pressInvoicesThen(leave, { kind: "ok", url: PORTAL_URL });

    expect(openLink).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a member",
      answer: { kind: "ok", plan: MEMBER },
      card: "plan-card",
    },
    { name: "nobody", answer: { kind: "no-access" }, card: "plan-error" },
  ] satisfies readonly {
    readonly name: string;
    readonly answer: ReadBillingPlanFetchResult;
    readonly card: string;
  }[])(
    "opens nothing once the plan's answer says the admin is $name in the team",
    async ({ answer, card }) => {
      const asked = Promise.withResolvers<OpenBillingPortalFetchResult>();
      creditsAuth.openBillingPortal.mockReturnValue(asked.promise);
      await showCard(ADMIN);
      fireEvent.click(button("Invoices"));
      await waitFor(() =>
        expect(creditsAuth.openBillingPortal).toHaveBeenCalledTimes(1),
      );
      creditsAuth.readBillingPlan.mockResolvedValue(answer);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => {
        expect(screen.getByTestId(card)).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Invoices" })).toBeNull();
      });

      await act(async () => {
        asked.resolve({ kind: "ok", url: PORTAL_URL });
        await asked.promise;
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));

      expect(openLink).not.toHaveBeenCalled();
    },
  );

  it("says nothing of the other account's press on the picked one", async () => {
    await pressInvoicesThen(PICKS_ANOTHER.leave, { kind: "nothing-yet" });

    expect(await screen.findByTestId("plan-card")).toBeTruthy();
    expect(screen.queryByText("No invoices yet.")).toBeNull();
  });
});

describe("the pages at Stripe", () => {
  it.each([
    { second: "Invoices", name: "the same link" },
    { second: "Payment details", name: "the other link" },
  ])("asks once for two presses on $name", async ({ second }) => {
    const asked = Promise.withResolvers<OpenBillingPortalFetchResult>();
    creditsAuth.openBillingPortal.mockReturnValue(asked.promise);
    await showCard(OWNER);
    const first = button("Invoices");
    const other = button(second);

    act(() => {
      fireEvent.click(first);
      fireEvent.click(other);
    });

    await waitFor(() => expect(first.getAttribute("aria-busy")).toBe("true"));
    expect(first).toHaveProperty("disabled", true);
    expect(button("Payment details")).toHaveProperty("disabled", true);
    expect(button("Payment details").getAttribute("aria-busy")).toBe("false");
    await act(async () => {
      asked.resolve({ kind: "ok", url: PORTAL_URL });
      await asked.promise;
    });
    expect(creditsAuth.openBillingPortal).toHaveBeenCalledTimes(1);
    expect(creditsAuth.openBillingPortal).toHaveBeenCalledWith(
      { account: "personal", page: "invoices" },
      expect.any(AbortSignal),
    );
    expect(openLink).toHaveBeenCalledTimes(1);
  });

  it("opens the address in the browser from the desktop app", async () => {
    await showCard(OWNER);

    fireEvent.click(button("Invoices"));

    await waitFor(() =>
      expect(openLink).toHaveBeenCalledWith(PORTAL_URL, "account", null),
    );
  });

  it("goes to the address in this tab on the website", async () => {
    const assign = vi.fn<(url: string) => void>();
    vi.stubGlobal("location", { ...window.location, assign });
    setWebApp(true);
    await showCard(OWNER);

    fireEvent.click(button("Invoices"));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(PORTAL_URL));
    expect(openLink).not.toHaveBeenCalled();
  });

  it("asks for the payment page from Update payment", async () => {
    await showCard({ ...OWNER, plan: FAILED_PLAN });

    fireEvent.click(button("Update payment"));

    await waitFor(() =>
      expect(creditsAuth.openBillingPortal).toHaveBeenCalledWith(
        { account: "personal", page: "payment" },
        expect.any(AbortSignal),
      ),
    );
  });

  it.each([
    { press: "Invoices", line: "No invoices yet." },
    { press: "Payment details", line: "No payment details yet." },
  ])("says $line when Stripe has nothing yet", async ({ press, line }) => {
    creditsAuth.openBillingPortal.mockResolvedValue({ kind: "nothing-yet" });
    await showCard(OWNER);

    fireEvent.click(button(press));

    expect(await screen.findByText(line)).toBeTruthy();
    expect(openLink).not.toHaveBeenCalled();
  });

  it("says a page that did not open, and opens it on the next press", async () => {
    creditsAuth.openBillingPortal.mockResolvedValueOnce({
      kind: "network-error",
    });
    await showCard(OWNER);

    fireEvent.click(button("Invoices"));
    expect(
      await screen.findByText("Couldn't open this page. Try again."),
    ).toBeTruthy();
    fireEvent.click(button("Invoices"));

    await waitFor(() => expect(openLink).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByText("Couldn't open this page. Try again."),
    ).toBeNull();
  });

  it("leaves only the member's card when the portal says there is no access", async () => {
    creditsAuth.openBillingPortal.mockResolvedValue({ kind: "no-access" });
    await showCard(ADMIN);
    await settled();
    answerPlan(MEMBER);

    fireEvent.click(button("Invoices"));

    await waitFor(() =>
      expect(cardLines(screen.getByTestId("plan-card"))).toEqual([
        ...OWNER_LINES,
        "2 seats",
        NEXT_LINE,
      ]),
    );
  });

  it.each([
    {
      name: "a team",
      answer: ADMIN,
      url: "https://traycer.ai/team/acme/billing",
    },
    { name: "Personal", answer: OWNER, url: "https://traycer.ai/billing" },
  ])("opens $name's Billing page from Manage plan", async ({ answer, url }) => {
    await showCard(answer);

    fireEvent.click(button("Manage plan"));

    expect(openLink).toHaveBeenCalledWith(
      url,
      "account",
      expect.objectContaining({ type: "click" }),
    );
  });
});
