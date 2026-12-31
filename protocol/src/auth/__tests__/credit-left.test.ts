import { describe, expect, it } from "vitest";
import {
  creditLeftAt,
  creditLeftNotes,
  creditPartText,
  teamCreditLeftNotes,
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
  expect(creditPartText(trial, end - duration, dollars)).toBe(
    `$2.00 trial, ends in ${time}`,
  );
});

describe("creditLeftNotes", () => {
  it("mentions trial credit starting exactly two days before expiry", () => {
    expect(creditLeftNotes(creditLeft, end - 2 * day - 1, dollars)).toEqual([]);
    expect(creditLeftNotes(creditLeft, end - 2 * day, dollars)).toEqual([
      "Trial credit: $2.00 left, ends in 2 days",
    ]);
  });

  it("names the low kind and the credit that can cover it next", () => {
    expect(
      creditLeftNotes(
        { ...creditLeft, lines: [{ ...model, low: true }, anything] },
        now,
        dollars,
      ),
    ).toEqual(["Model use: $2.00 left, then the $45.00 for anything"]);
  });

  it("mentions an exhausted kind only once the general balance runs out", () => {
    const spent: CreditLeftLine = {
      pays: "sandbox",
      left: 0,
      low: true,
      parts: [],
    };
    expect(
      creditLeftNotes({ total: 45, lines: [spent, anything] }, now, dollars),
    ).toEqual([]);
    expect(
      creditLeftNotes(
        { total: 0, lines: [spent, { ...spent, pays: "any" }] },
        now,
        dollars,
      ),
    ).toEqual(["Sandboxes: $0.00 left"]);
  });
});

it("warns from 80% of a member's budget used and never for an unassigned budget", () => {
  expect(
    teamCreditLeftNotes(
      { ...member, total: 10.61, budget: { ...member.budget, left: 0.61 } },
      dollars,
    ),
  ).toEqual([]);
  expect(teamCreditLeftNotes(member, dollars)).toEqual([
    "Your budget: $0.60 of $3.00 left",
  ]);
  expect(
    teamCreditLeftNotes(
      { ...member, total: 10, budget: { left: 0, of: 0, renewsAt: null } },
      dollars,
    ),
  ).toEqual([]);
});
