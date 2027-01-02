import { describe, expect, it } from "vitest";
import {
  chosenTransactionPeriod,
  trailingTransactionPeriod,
} from "@/lib/usage-analytics/transaction-period";

// Noon in India on 10 January, five and a half hours ahead of UTC.
const ZONE = "Asia/Kolkata";
const NOW = Date.parse("2027-01-10T06:30:00.000Z");

describe("trailingTransactionPeriod", () => {
  it("starts 7 days at the local midnight six days ago and stays open", () => {
    expect(trailingTransactionPeriod(7, ZONE, NOW)).toEqual({
      kind: "ready",
      from: "2027-01-03T18:30:00.000Z",
      to: null,
    });
  });
});

describe("chosenTransactionPeriod", () => {
  it("stays open where the chosen days end today", () => {
    expect(
      chosenTransactionPeriod(
        { from: "2027-01-04", to: "2027-01-10" },
        ZONE,
        NOW,
      ),
    ).toEqual({ kind: "ready", from: "2027-01-03T18:30:00.000Z", to: null });
  });

  it("ends an earlier day at its last millisecond in the zone", () => {
    expect(
      chosenTransactionPeriod(
        { from: "2027-01-04", to: "2027-01-08" },
        ZONE,
        NOW,
      ),
    ).toEqual({
      kind: "ready",
      from: "2027-01-03T18:30:00.000Z",
      to: "2027-01-08T18:29:59.999Z",
    });
  });

  // New York's clocks go back on 7 November 2027, inside these 90 days, so the
  // first of them starts four hours behind UTC and today five.
  it("takes 90 calendar days across a clock change", () => {
    expect(
      chosenTransactionPeriod(
        { from: "2027-08-23", to: "2027-11-20" },
        "America/New_York",
        Date.parse("2027-11-20T17:00:00.000Z"),
      ),
    ).toEqual({ kind: "ready", from: "2027-08-23T04:00:00.000Z", to: null });
  });

  it.each([
    {
      name: "91 days",
      dates: { from: "2026-10-12", to: "2027-01-10" },
      message: "Choose 90 days or fewer.",
    },
    {
      name: "a first day after the last",
      dates: { from: "2027-01-09", to: "2027-01-08" },
      message: "The first day is after the last day.",
    },
    {
      name: "a last day after today",
      dates: { from: "2027-01-09", to: "2027-01-11" },
      message: "The last day can't be after today.",
    },
    {
      name: "no first day",
      dates: { from: "", to: "2027-01-10" },
      message: "Choose a first and a last day.",
    },
    {
      name: "no last day",
      dates: { from: "2027-01-09", to: "" },
      message: "Choose a first and a last day.",
    },
  ])("refuses $name", ({ dates, message }) => {
    expect(chosenTransactionPeriod(dates, ZONE, NOW)).toEqual({
      kind: "invalid",
      message,
    });
  });
});
