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
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import type { ListCreditTransactionsFetchResult } from "@traycer-clients/shared/auth/credit-transactions";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  creditTransaction,
  transactionsAnswer,
} from "@/components/usage-analytics/__tests__/credit-transaction-fixtures";
import { UsageTransactions } from "@/components/usage-analytics/usage-transactions";
import type { UsageSummaryWindowDays } from "@/hooks/usage-analytics/use-usage-summary-query";
import { setMobileApp } from "@/lib/mobile-app";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import type { TransactionDates } from "@/lib/usage-analytics/transaction-period";
import { useAuthStore } from "@/stores/auth/auth-store";

const INSTALLED_CASES = BUYING_CASES.filter((entry) => entry.platform !== null);

const viewerZone = vi.hoisted((): { current: string | null } => ({
  current: null,
}));
vi.mock("@/lib/usage-analytics/viewer-timezone", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/usage-analytics/viewer-timezone")
    >();
  return {
    getViewerTimeZone: () => viewerZone.current ?? actual.getViewerTimeZone(),
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
}));

let queryClient: QueryClient;

function Transactions(): ReactNode {
  const [windowDays, setWindowDays] = useState<UsageSummaryWindowDays>(30);
  const [dates, setDates] = useState<TransactionDates | null>(null);
  return (
    <UsageTransactions
      windowDays={windowDays}
      onWindowDaysChange={setWindowDays}
      dates={dates}
      onDatesChange={setDates}
      note={null}
    />
  );
}

function mount(): void {
  render(
    <QueryClientProvider client={queryClient}>
      <Transactions />
    </QueryClientProvider>,
  );
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

/** The cells of the row that names `name`: date, use, payers, amount. */
function cellsOf(name: string): HTMLElement[] {
  const row = screen.getByText(name, { exact: false }).closest("tr");
  if (row === null) throw new Error(`no row for ${name}`);
  return within(row).getAllByRole("cell");
}

function paidAndAmount(name: string): (string | null)[] {
  return cellsOf(name)
    .slice(2)
    .map((cell) => cell.textContent);
}

const SHARES = creditTransaction({
  id: "log-shares",
  name: "Traycer Inference",
  userQuery: "Fix the build",
  amount: 0.06,
  sources: [
    { kind: "plan", label: "Plan", amount: 0.005 },
    { kind: "bundle", label: "$5 bundle", amount: 0.055 },
  ],
});
const ONE_SOURCE = creditTransaction({ id: "log-one" });

const OLD_ANSWER = transactionsAnswer(
  [creditTransaction({ id: "log-old", name: "Old row" })],
  null,
);
const NEW_ANSWER = transactionsAnswer(
  [creditTransaction({ id: "log-new", name: "New row" })],
  null,
);

/** The first read waits for `release`; every later one answers at once. */
function holdFirstRead(): { release: () => Promise<void> } {
  const held = Promise.withResolvers<ListCreditTransactionsFetchResult>();
  creditsAuth.listCreditTransactions.mockReturnValueOnce(held.promise);
  creditsAuth.listCreditTransactions.mockResolvedValue(NEW_ANSWER);
  return {
    release: () =>
      act(async () => {
        held.resolve(OLD_ANSWER);
        await held.promise;
      }),
  };
}

beforeEach(() => {
  queryClient = makeCreditsQueryClient();
  creditsAuth.listCreditTransactions.mockReset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  signIn("u1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setMobileApp(false);
  leaveBuyingCase();
  viewerZone.current = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("<UsageTransactions />", () => {
  it("names one source alone, and gives each of several its own share in dollars", async () => {
    creditsAuth.listCreditTransactions.mockResolvedValue(
      transactionsAnswer([ONE_SOURCE, SHARES], null),
    );
    mount();
    await screen.findByTestId("usage-transactions");

    expect(paidAndAmount("Sandbox compute")).toEqual(["Plan", "$0.055"]);
    expect(paidAndAmount("Traycer Inference")).toEqual([
      "Plan $0.005\n$5 bundle $0.055",
      "$0.06",
    ]);
    expect(cellsOf("Traycer Inference")[1]?.textContent).toContain(
      "Fix the build",
    );
  });

  it.each(INSTALLED_CASES)(
    "shows credits, and no price in a bundle's name, in the installed app: $name",
    async (installed) => {
      enterBuyingCase(installed);
      const priced = creditTransaction({
        ...SHARES,
        sources: [
          { kind: "plan", label: "Plan", amount: 0.005 },
          { kind: "bundle", label: "Starter CAD 20", amount: 0.055 },
        ],
      });
      creditsAuth.listCreditTransactions.mockResolvedValue(
        transactionsAnswer([ONE_SOURCE, priced], null),
      );
      mount();
      await screen.findByTestId("usage-transactions");

      expect(paidAndAmount("Sandbox compute")).toEqual([
        "Plan",
        "0.055 credits",
      ]);
      expect(paidAndAmount("Traycer Inference")).toEqual([
        "Plan 0.005 credits\nBundle 0.055 credits",
        "0.06 credits",
      ]);
      expect(document.body.textContent).not.toContain("CAD");
    },
  );

  it.each([
    { amount: 0.0045, desktop: "$0.004", phone: "0.004 credits" },
    { amount: -0.0005, desktop: "-$0.001", phone: "-0.001 credits" },
    { amount: 0.0004, desktop: "<$0.001", phone: "<0.001 credits" },
    { amount: -0.0004, desktop: "-<$0.001", phone: "-<0.001 credits" },
    { amount: 0, desktop: "$0.00", phone: "0.00 credits" },
  ])(
    "shows a row of $amount as $desktop, and $phone in the installed phone app",
    async ({ amount, desktop, phone }) => {
      creditsAuth.listCreditTransactions.mockResolvedValue(
        transactionsAnswer(
          [
            creditTransaction({
              amount,
              sources: [{ kind: "plan", label: "Plan", amount }],
            }),
          ],
          null,
        ),
      );
      mount();
      await screen.findByTestId("usage-transactions");
      expect(paidAndAmount("Sandbox compute")).toEqual(["Plan", desktop]);

      cleanup();
      setMobileApp(true);
      mount();
      await screen.findByTestId("usage-transactions");
      expect(paidAndAmount("Sandbox compute")).toEqual(["Plan", phone]);
    },
  );

  it("dates a row by the day in the zone the period's days are counted in", async () => {
    viewerZone.current = "Pacific/Kiritimati";
    creditsAuth.listCreditTransactions.mockResolvedValue(
      transactionsAnswer(
        [creditTransaction({ createdAt: "2027-01-01T12:00:00.000Z" })],
        null,
      ),
    );
    mount();
    await screen.findByTestId("usage-transactions");

    expect(cellsOf("Sandbox compute")[0]?.textContent).toMatch(/Jan\s2\b/);
  });

  it("marks a row in progress or failed, and shows no amount or source for it", async () => {
    creditsAuth.listCreditTransactions.mockResolvedValue(
      transactionsAnswer(
        [
          creditTransaction({
            id: "log-running",
            name: "Voice minutes",
            status: "IN_PROGRESS",
          }),
          creditTransaction({
            id: "log-failed",
            name: "Voice answers",
            status: "FAILED",
          }),
        ],
        null,
      ),
    );
    mount();
    await screen.findByTestId("usage-transactions");

    expect(cellsOf("Voice minutes")[1]?.textContent).toContain("In progress");
    expect(cellsOf("Voice answers")[1]?.textContent).toContain("Failed");
    expect(paidAndAmount("Voice minutes")).toEqual(["", ""]);
    expect(paidAndAmount("Voice answers")).toEqual(["", ""]);
  });

  it("says a period has no transactions", async () => {
    creditsAuth.listCreditTransactions.mockResolvedValue(
      transactionsAnswer([], null),
    );
    mount();

    expect(
      await screen.findByText("No transactions in this period."),
    ).toBeTruthy();
    expect(screen.queryByTestId("usage-transactions")).toBeNull();
  });

  it("says a failed read, and shows the rows after Retry", async () => {
    creditsAuth.listCreditTransactions.mockResolvedValueOnce({
      kind: "network-error",
    });
    creditsAuth.listCreditTransactions.mockResolvedValue(NEW_ANSWER);
    mount();
    expect(
      await screen.findByText("Couldn't read your transactions."),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("New row")).toBeTruthy();
    expect(screen.queryByText("Couldn't read your transactions.")).toBeNull();
  });

  it("keeps the rows through a failed refresh, says so, and refreshes them on Retry", async () => {
    creditsAuth.listCreditTransactions
      .mockResolvedValueOnce(OLD_ANSWER)
      .mockResolvedValueOnce({ kind: "network-error" })
      .mockResolvedValueOnce(NEW_ANSWER);
    mount();
    await screen.findByText("Old row");

    await act(() => queryClient.invalidateQueries());

    expect(
      await screen.findByText("Couldn't refresh your transactions."),
    ).toBeTruthy();
    expect(screen.getByText("Old row")).toBeTruthy();
    expect(screen.queryByText("Couldn't load more transactions.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("New row")).toBeTruthy();
    expect(
      screen.queryByText("Couldn't refresh your transactions."),
    ).toBeNull();
  });

  it("adds the next page with Show more, keeping the rows through a failed one, until the last", async () => {
    const user = userEvent.setup();
    creditsAuth.listCreditTransactions
      .mockResolvedValueOnce(
        transactionsAnswer(
          [creditTransaction({ id: "log-1", name: "First page row" })],
          "cursor-2",
        ),
      )
      .mockResolvedValueOnce({ kind: "network-error" })
      .mockResolvedValueOnce(
        transactionsAnswer(
          [creditTransaction({ id: "log-2", name: "Second page row" })],
          null,
        ),
      );
    mount();
    await screen.findByText("First page row");

    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(
      await screen.findByText("Couldn't load more transactions."),
    ).toBeTruthy();
    expect(screen.getByText("First page row")).toBeTruthy();
    expect(
      screen.queryByText("Couldn't refresh your transactions."),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("Second page row")).toBeTruthy();
    expect(screen.getByText("First page row")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.queryByText("Couldn't load more transactions.")).toBeNull();
    expect(
      creditsAuth.listCreditTransactions.mock.calls.map(
        ([request]) => request.cursor,
      ),
    ).toEqual([null, "cursor-2", "cursor-2"]);
  });

  it("never shows the late answer for dates no longer picked", async () => {
    const user = userEvent.setup();
    const first = holdFirstRead();
    mount();
    await waitFor(() =>
      expect(creditsAuth.listCreditTransactions).toHaveBeenCalledTimes(1),
    );

    await user.click(screen.getByRole("tab", { name: "7 days" }));
    expect(await screen.findByText("New row")).toBeTruthy();
    await first.release();

    expect(screen.getByText("New row")).toBeTruthy();
    expect(screen.queryByText("Old row")).toBeNull();
  });

  it("never shows the late answer for the person signed in before", async () => {
    const first = holdFirstRead();
    mount();
    await waitFor(() =>
      expect(creditsAuth.listCreditTransactions).toHaveBeenCalledTimes(1),
    );

    act(() => signIn("u2"));
    expect(await screen.findByText("New row")).toBeTruthy();
    await first.release();

    expect(screen.getByText("New row")).toBeTruthy();
    expect(screen.queryByText("Old row")).toBeNull();
  });

  it("leaves none of one person's rows for the next to sign in", async () => {
    creditsAuth.listCreditTransactions.mockResolvedValueOnce(OLD_ANSWER);
    mount();
    await screen.findByText("Old row");
    creditsAuth.listCreditTransactions.mockReturnValue(
      new Promise(() => undefined),
    );

    act(() => signIn("u2"));

    expect(screen.queryByText("Old row")).toBeNull();
    expect(screen.getByText("Loading transactions…")).toBeTruthy();
  });

  it("says what is wrong with the chosen days, and asks for nothing", async () => {
    const user = userEvent.setup();
    creditsAuth.listCreditTransactions.mockResolvedValue(NEW_ANSWER);
    mount();
    await screen.findByText("New row");
    await user.click(screen.getByRole("tab", { name: "Custom dates" }));
    await screen.findByText("New row");
    creditsAuth.listCreditTransactions.mockClear();

    fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });

    expect(
      await screen.findByText("Choose a first and a last day."),
    ).toBeTruthy();
    expect(screen.queryByText("New row")).toBeNull();
    expect(creditsAuth.listCreditTransactions).not.toHaveBeenCalled();
  });
});
