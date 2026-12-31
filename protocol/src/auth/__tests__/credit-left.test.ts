import { describe, expect, it, vi } from "vitest";
import {
  creditLeftAt,
  creditLeftWarnings,
  creditPartsText,
  teamCreditLeftWarnings,
  creditLeftChangesAt,
  teamCreditLeftChangesAt,
  missesClaimedOffer,
  readBalanceUntil,
  type CreditLeftLine,
} from "../credit-left";
import {
  anything,
  creditLeft,
  member,
  model,
  trial,
} from "./credit-left-fixture";

const end = Date.parse(trial.endsAt);
const hour = 3600000;
const day = 24 * hour;
const now = end - 3 * day;
const dollars = (amount: number) => `$${amount.toFixed(2)}`;

it("removes an expired part from its line and the total exactly at its end", () => {
  const other = {
    ...trial,
    source: "offer" as const,
    name: "Launch",
    left: 1.1,
    endsAt: "2026-06-05T00:00:00.000Z",
  };
  const balance = {
    total: 48.1,
    lines: [{ ...model, left: 3.1, parts: [trial, other] }, anything],
  };
  expect(creditLeftAt(balance, end - 1)).toEqual(balance);
  expect(creditLeftAt(balance, end)).toEqual({
    total: 46.1,
    lines: [{ ...model, left: 1.1, parts: [other] }, anything],
  });
});

it.each([
  [3 * day - 1, "2 days"],
  [2 * day - 1, "1 day"],
  [day - 1, "23 hours"],
  [2 * hour - 1, "1 hour"],
  [hour - 1, "under an hour"],
] as const)("describes %i ms left without rounding up", (duration, time) => {
  expect(creditPartsText([trial], end - duration, dollars)).toBe(
    `Trial, ends in ${time}.`,
  );
});

const bundle = { ...trial, source: "bundle" as const, endsAt: null };
it("keeps a single part's label and shows amounts only when there are several parts", () => {
  const offer = {
    ...trial,
    source: "offer" as const,
    name: "iOS Launch",
    left: 3,
  };
  expect(creditPartsText([bundle], now, dollars)).toBe("Bundle, never ends.");
  expect(creditPartsText([offer], now, dollars)).toBe(
    "iOS Launch, ends in 3 days.",
  );
  expect(creditPartsText([offer, bundle], now, dollars)).toBe(
    "$3.00 iOS Launch, ends in 3 days. $2.00 bundle, never ends.",
  );
});

describe("creditLeftWarnings", () => {
  it("mentions trial credit starting exactly two days before expiry", () => {
    expect(creditLeftWarnings(creditLeft, end - 2 * day - 1, dollars)).toEqual({
      totalLow: false,
      notes: [],
    });
    expect(
      creditLeftWarnings(creditLeft, end - 2 * day, dollars).notes,
    ).toEqual(["Trial credit: $2.00 left, ends in 2 days"]);
  });

  it.each(["model", "sandbox", "any"] as const)(
    "highlights the total alone when only %s is present and low",
    (pays) => {
      expect(
        creditLeftWarnings(
          { total: 2, lines: [{ ...model, pays, low: true }] },
          now,
          dollars,
        ),
      ).toEqual({ totalLow: true, notes: [] });
    },
  );

  it("names every low balance, including general credit", () => {
    expect(
      creditLeftWarnings(
        {
          total: 49,
          lines: [
            { ...model, low: true },
            { ...model, pays: "sandbox", low: true },
            { ...anything, low: true },
          ],
        },
        now,
        dollars,
      ),
    ).toEqual({
      totalLow: false,
      notes: [
        "Model use: $2.00 left, Sandboxes: $2.00 left, For anything: $45.00 left",
      ],
    });
  });

  it("pairs a low restricted balance with healthy general credit without implying spend order", () => {
    expect(
      creditLeftWarnings(
        { ...creditLeft, lines: [{ ...model, low: true }, anything] },
        now,
        dollars,
      ).notes,
    ).toEqual(["Model use: $2.00 left, For anything: $45.00 left"]);
  });

  it("names a spent kind only when general credit can no longer cover it", () => {
    const spent: CreditLeftLine = {
      pays: "sandbox",
      left: 0,
      low: true,
      parts: [],
    };
    expect(
      creditLeftWarnings({ total: 45, lines: [spent, anything] }, now, dollars)
        .notes,
    ).toEqual([]);
    expect(
      creditLeftWarnings({ total: 2, lines: [spent, model] }, now, dollars)
        .notes,
    ).toEqual(["Sandboxes: $0.00 left"]);
  });

  it.each([
    { hours: 36, amount: "$2.00" },
    { hours: 12.5, amount: "$2.00" },
    { hours: 12, amount: "$5.00" },
  ])(
    "counts only the first expiring trials when another expires in $hours hours",
    ({ hours, amount }) => {
      const at = end - 12 * hour;
      const second = {
        ...trial,
        left: 3,
        endsAt: new Date(at + hours * hour).toISOString(),
      };
      expect(
        creditLeftWarnings(
          {
            total: 50,
            lines: [{ ...model, left: 5, parts: [second, trial] }, anything],
          },
          at,
          dollars,
        ).notes,
      ).toEqual([`Trial credit: ${amount} left, ends in 12 hours`]);
    },
  );
});

it("uses the member's low flag and avoids repeating the total when the seat is spent", () => {
  expect(
    teamCreditLeftWarnings(
      { ...member, budget: { ...member.budget, low: false } },
      dollars,
    ),
  ).toEqual({ totalLow: false, notes: [] });
  expect(teamCreditLeftWarnings(member, dollars)).toEqual({
    totalLow: false,
    notes: ["Your budget: $0.60 of $3.00 left"],
  });
  expect(
    teamCreditLeftWarnings(
      { ...member, total: 0.6, seat: { ...member.seat, left: 0 } },
      dollars,
    ),
  ).toEqual({ totalLow: true, notes: [] });
});

it("chooses the earliest expiry or renewal and leaves undated balances alone", () => {
  expect(creditLeftChangesAt(creditLeft)).toBe(end);
  const sooner = new Date(now + hour).toISOString();
  expect(
    creditLeftChangesAt({
      ...creditLeft,
      lines: [
        model,
        { ...anything, parts: [{ ...anything.parts[0], renewsAt: sooner }] },
      ],
    }),
  ).toBe(now + hour);
  expect(
    creditLeftChangesAt({
      total: 2,
      lines: [{ ...model, pays: "any", parts: [bundle] }],
    }),
  ).toBeNull();
  const offer = { ...trial, source: "offer" as const, name: "Launch" };
  expect(
    teamCreditLeftChangesAt({
      ...member,
      account: { total: 2, lines: [{ ...model, parts: [offer] }] },
    }),
  ).toBe(end);
  expect(teamCreditLeftChangesAt(member)).toBe(
    Date.parse("2026-06-15T00:00:00.000Z"),
  );
  expect(
    teamCreditLeftChangesAt({
      ...member,
      seat: { ...member.seat, renewsAt: sooner },
    }),
  ).toBe(now + hour);
  expect(
    teamCreditLeftChangesAt({
      ...member,
      budget: { ...member.budget, renewsAt: null },
    }),
  ).toBeNull();
});

it("waits only for an active, unexpired claim missing from an available balance", () => {
  const offer = { id: "c1", claim: "active" as const, endsAt: trial.endsAt };
  const balance = {
    creditLeft,
    campaignCredits: [
      {
        campaignId: "c2",
        name: "Trial",
        description: null,
        grantCredits: 2,
        remainingCredits: 2,
        endsAt: trial.endsAt,
      },
    ],
  };
  expect(missesClaimedOffer(balance, [offer], now)).toBe(true);
  expect(missesClaimedOffer(balance, [{ ...offer, id: "c2" }], now)).toBe(
    false,
  );
  expect(missesClaimedOffer(balance, [offer], end)).toBe(false);
  expect(
    missesClaimedOffer(balance, [{ ...offer, claim: "revoked" }], now),
  ).toBe(false);
  expect(missesClaimedOffer({}, [offer], now)).toBe(false);
});

describe("readBalanceUntil", () => {
  it("stops on the first settled read", async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const read = vi.fn(async () => 75).mockResolvedValueOnce(25);
    const done = readBalanceUntil(read, (total) => total === 75);
    await vi.runAllTimersAsync();
    await done;
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("gives up after five attempts over ten seconds", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const read = vi.fn(async () => 25);
    const start = Date.now();
    const done = readBalanceUntil(read, (total) => total === 75);
    await vi.runAllTimersAsync();
    await done;
    expect(read).toHaveBeenCalledTimes(5);
    expect(Date.now() - start).toBe(10000);
  });
});
