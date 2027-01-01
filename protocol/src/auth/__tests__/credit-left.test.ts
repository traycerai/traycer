import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  creditLeftAt,
  creditLeftWarnings,
  creditPartsText,
  teamCreditLeftWarnings,
  creditLeftChangedAt,
  teamCreditLeftChangedAt,
  countsOffer,
  disagreesWithOffers,
  nextChangeRead,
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

it("waits five seconds after each expiry or renewal before reporting the latest change", () => {
  const renewal = Date.parse("2026-07-01T00:00:00Z");
  expect(creditLeftChangedAt(creditLeft, end + 4999)).toBeNull();
  expect(creditLeftChangedAt(creditLeft, end + 5000)).toBe(end);
  expect(creditLeftChangedAt(creditLeft, renewal + 4999)).toBe(end);
  expect(creditLeftChangedAt(creditLeft, renewal + 5000)).toBe(renewal);
  expect(
    creditLeftChangedAt(
      { total: 2, lines: [{ ...model, pays: "any", parts: [bundle] }] },
      renewal,
    ),
  ).toBeNull();
});

it("considers shared offers, seat renewal and budget reset for a member", () => {
  const seat = end + day;
  const budget = Date.parse("2026-06-15T00:00:00Z");
  const entry = {
    ...member,
    seat: { ...member.seat, renewsAt: new Date(seat).toISOString() },
    account: {
      total: 2,
      lines: [
        {
          ...model,
          parts: [{ ...trial, source: "offer" as const, name: "Launch" }],
        },
      ],
    },
  };
  expect(teamCreditLeftChangedAt(entry, end + 4999)).toBeNull();
  expect(teamCreditLeftChangedAt(entry, end + 5000)).toBe(end);
  expect(teamCreditLeftChangedAt(entry, seat + 5000)).toBe(seat);
  expect(teamCreditLeftChangedAt(entry, budget + 5000)).toBe(budget);
});

it("retries an unchanged date once on a later tick and starts over for a new date or account", () => {
  const tick = end + 5000;
  const at = (time: number) => creditLeftChangedAt(creditLeft, time);
  expect(nextChangeRead(null, "a", at(end), end)).toBeNull();
  const first = nextChangeRead(null, "a", at(tick), tick);
  expect(first).toEqual({
    account: "a",
    changedAt: end,
    readAt: tick,
    retried: false,
  });
  expect(nextChangeRead(first, "a", at(tick), tick)).toBeNull();
  const retry = nextChangeRead(first, "a", at(tick + hour), tick + hour);
  expect(retry).toMatchObject({ retried: true, readAt: tick + hour });
  expect(
    nextChangeRead(retry, "a", at(tick + 2 * hour), tick + 2 * hour),
  ).toBeNull();
  expect(
    nextChangeRead(retry, "b", at(tick + 2 * hour), tick + 2 * hour),
  ).toMatchObject({ account: "b", retried: false });
  const later = Date.parse("2026-07-01T00:00:00Z");
  expect(
    nextChangeRead(retry, "a", at(later + 5000), later + 5000),
  ).toMatchObject({ changedAt: later, retried: false });
});

const campaignCredit = {
  campaignId: "c2",
  name: "Trial",
  description: null,
  grantCredits: 2,
  remainingCredits: 2,
  endsAt: trial.endsAt,
};
const activeOffer = {
  id: "c1",
  claim: "active" as const,
  endsAt: trial.endsAt,
};

it("counts a split offer by its main id when only a part remains", () => {
  const balance = {
    creditLeft,
    campaignCredits: [{ ...campaignCredit, offerId: activeOffer.id }],
  };
  expect(countsOffer(balance, activeOffer.id)).toBe(true);
  expect(countsOffer(balance, campaignCredit.campaignId)).toBe(false);
  expect(disagreesWithOffers(balance, [activeOffer], now)).toBe(false);
});

it("disagrees with an active card when all its credits are gone", () => {
  const balance = {
    creditLeft: { total: anything.left, lines: [anything] },
    campaignCredits: [],
  };
  expect(disagreesWithOffers(balance, [activeOffer], now)).toBe(true);
});

it("checks active and revoked offers by campaign id when offerId is absent", () => {
  const balance = { creditLeft, campaignCredits: [campaignCredit] };
  expect(countsOffer(balance, campaignCredit.campaignId)).toBe(true);
  const revoked = {
    ...activeOffer,
    id: campaignCredit.campaignId,
    claim: "revoked" as const,
  };
  expect(disagreesWithOffers(balance, [activeOffer], now)).toBe(true);
  expect(
    disagreesWithOffers(
      balance,
      [{ ...activeOffer, id: campaignCredit.campaignId }],
      now,
    ),
  ).toBe(false);
  expect(disagreesWithOffers(balance, [revoked], now)).toBe(true);
  expect(
    disagreesWithOffers(balance, [{ ...revoked, id: activeOffer.id }], now),
  ).toBe(false);
  expect(disagreesWithOffers(balance, [activeOffer, revoked], end)).toBe(false);
  expect(
    disagreesWithOffers(
      { campaignCredits: balance.campaignCredits },
      [activeOffer, revoked],
      now,
    ),
  ).toBe(false);
});

describe("readBalanceUntil", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["stale", "rejected"])(
    "stops at the first settled read after a %s answer",
    async (initial) => {
      const read = vi.fn(() => Promise.resolve(75));
      if (initial === "stale") read.mockResolvedValueOnce(25);
      else read.mockRejectedValueOnce(new Error("unavailable"));
      const done = readBalanceUntil(
        read,
        (total) => total === 75,
        new AbortController().signal,
      );
      await vi.runAllTimersAsync();
      await done;
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it("spaces five unsuccessful reads one second further apart each time", async () => {
    const start = Date.now();
    const times: number[] = [];
    const done = readBalanceUntil(
      () => {
        times.push(Date.now() - start);
        return Promise.resolve(25);
      },
      () => false,
      new AbortController().signal,
    );
    await vi.runAllTimersAsync();
    await done;
    expect(times).toEqual([0, 1000, 3000, 6000, 10000]);
  });

  it("aborts a stalled first read at the 15 second deadline", async () => {
    const read = vi.fn((_signal: AbortSignal) => new Promise<number>(() => {}));
    const done = readBalanceUntil(
      read,
      () => false,
      new AbortController().signal,
    );
    const [signal] = read.mock.calls[0];
    await vi.advanceTimersByTimeAsync(14999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(signal.aborted).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("finishes during the first wait when cancelled without starting another read", async () => {
    const controller = new AbortController();
    const read = vi.fn(() => Promise.resolve(25));
    const done = readBalanceUntil(read, () => false, controller.signal);
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await done;
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not read after cancellation", async () => {
    const read = vi.fn(() => Promise.resolve(25));
    await readBalanceUntil(read, () => false, AbortSignal.abort());
    expect(read).not.toHaveBeenCalled();
  });
});
