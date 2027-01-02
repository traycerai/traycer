import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  userSandboxCostSchema,
  userSandboxCostSchemaV2,
} from "@traycer/protocol/host/sandbox-control";
import {
  BOOKING_USAGE,
  LEGACY_COST,
  LEGACY_USAGE,
  RETURN_DAY_COST,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking-usage";

const entry = hostRpcRegistry["host.usage.sandboxSummary"];
const contract = entry[1].versions[0].contract;
const request = {
  epicId: "epic-1",
  owner: null,
  timezone: "UTC",
  windowDays: 7,
  window: "epic",
  page: { limit: 100, cursor: null },
  sandboxId: null,
} as const;

describe("host.usage.sandboxSummary@1.0", () => {
  it("is optional for older hosts and carries the requested scope", () => {
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(contract.method);
    expect(entry[1].latestMinor).toBe(0);
    expect(contract.requestSchema.parse(request)).toEqual(request);
    expect(
      contract.requestSchema.safeParse({ ...request, windowDays: 0 }).success,
    ).toBe(false);
    expect(
      contract.requestSchema.safeParse({ ...request, hostId: "host-1" })
        .success,
    ).toBe(false);
  });

  it("preserves settled amounts, time and explicit missing coverage independently", () => {
    const response = {
      window: { fromAtMs: 1000, toAtMs: 2000 },
      coverage: "partial",
      totals: null,
      nextCursor: null,
      sandboxes: [
        {
          sandboxId: "sandbox-1",
          settledAmountMc: -10,
          awakeMinutes: 12,
          suspendedMinutes: 5,
          lifetimeAwakeMinutes: 100,
          days: [{ date: "2026-12-01", settledAmountMc: -10 }],
        },
        {
          sandboxId: "sandbox-2",
          settledAmountMc: null,
          awakeMinutes: null,
          suspendedMinutes: null,
          lifetimeAwakeMinutes: null,
          days: [],
        },
      ],
    };
    expect(contract.responseSchema.parse(response)).toEqual(response);
    expect(
      contract.responseSchema.safeParse({
        ...response,
        sandboxes: [{ ...response.sandboxes[0], awakeMinutes: -1 }],
      }).success,
    ).toBe(false);
  });

  it("carries a page or one sandbox, within the page bounds", () => {
    const paged = { ...request, page: { limit: 1, cursor: "next" } };
    const one = { ...request, page: null, sandboxId: "sandbox-1" };
    const account = {
      epicId: null,
      owner: { kind: "mine" },
      timezone: "UTC",
      windowDays: 30,
      page: { limit: 10, cursor: null },
      sandboxId: null,
    };
    expect(contract.requestSchema.parse(paged)).toEqual(paged);
    expect(contract.requestSchema.parse(account)).toEqual(account);
    expect(contract.requestSchema.parse(one)).toEqual(one);
    const { page, ...withoutPage } = request;
    for (const refused of [
      { ...request, page: { ...page, limit: 0 } },
      { ...request, page: { ...page, limit: 101 } },
      { ...request, page: { ...page, offset: 1 } },
      withoutPage,
    ])
      expect(contract.requestSchema.safeParse(refused).success).toBe(false);
  });

  it("carries a page's totals and next cursor", () => {
    const response = {
      window: { fromAtMs: 1000, toAtMs: 2000 },
      coverage: "complete",
      totals: { settledAmountMc: -4, sandboxCount: 501 },
      nextCursor: "next",
      sandboxes: [],
    };
    expect(contract.responseSchema.parse(response)).toEqual(response);
  });
});

describe("host.usage.sandboxSummary@2.0", () => {
  const contractV2 = entry[2].versions[0].contract;
  const response = {
    window: { fromAtMs: 1000, toAtMs: 2000 },
    coverage: "complete",
    totals: {
      settledAmountMc: -4,
      sandboxCount: 2,
      days: [
        { date: "2026-12-01", settledAmountMc: -10 },
        { date: "2026-12-02", settledAmountMc: 6 },
      ],
    },
    nextCursor: null,
    sortedBy: "charge",
    sandboxes: [],
  };

  it("carries the daily totals of a page, and none while charges are unavailable", () => {
    expect(contractV2.responseSchema.parse(response)).toEqual(response);
    const unavailable = {
      ...response,
      coverage: "unavailable",
      totals: { settledAmountMc: null, sandboxCount: null, days: [] },
    };
    expect(contractV2.responseSchema.parse(unavailable)).toEqual(unavailable);
  });

  const row = {
    sandboxId: "sandbox-1",
    settledAmountMc: -4,
    awakeMinutes: 12,
    suspendedMinutes: 5,
    lifetimeAwakeMinutes: 100,
    days: [],
  };
  const named = entry[2].versions[1];

  it("reads a row a 2.0.0 host sends without a name, as one with none", () => {
    const answer = { ...response, sandboxes: [row] };
    const released = contractV2.responseSchema.parse(answer);

    expect(released).toEqual(answer);
    expect(named.upgradeFromPreviousVersion.upgradeResponse(released)).toEqual({
      ...answer,
      sandboxes: [{ ...row, label: null }],
    });
  });

  it.each([
    ["a name", "Build box"],
    ["the longest name", "a".repeat(191)],
    ["no name", null],
  ])("carries a row with %s at 2.1", (_case, label) => {
    const answer = { ...response, sandboxes: [{ ...row, label }] };
    expect(named.contract.responseSchema.parse(answer)).toEqual(answer);
  });

  it.each([
    ["no label", undefined],
    ["an empty label", ""],
    ["a label over 191 characters", "a".repeat(192)],
  ])("refuses a row with %s at 2.1", (_case, label) => {
    expect(
      named.contract.responseSchema.safeParse({
        ...response,
        sandboxes: [{ ...row, label }],
      }).success,
    ).toBe(false);
  });

  it.each([
    ["no days", undefined],
    ["a malformed date", [{ date: "2026-12-1", settledAmountMc: 1 }]],
    ["a fractional charge", [{ date: "2026-12-01", settledAmountMc: 1.5 }]],
  ])("refuses totals with %s", (_name, days) => {
    expect(
      contractV2.responseSchema.safeParse({
        ...response,
        totals: { ...response.totals, days },
      }).success,
    ).toBe(false);
  });

  it("carries an account's read of one sandbox", () => {
    const one = {
      epicId: null,
      owner: { kind: "mine" },
      timezone: "UTC",
      windowDays: 7,
      page: null,
      sandboxId: "sandbox-1",
    };
    expect(contractV2.requestSchema.parse(one)).toEqual(one);
  });
});

describe("host.usage.sandboxSummary@2.2", () => {
  const released21 = entry[2].versions[1].contract;
  const booked = entry[2].versions[2];

  it("is the latest minor and keeps bookings with no sandbox row", () => {
    expect(entry[2].latestMinor).toBe(2);
    expect(booked.contract.schemaVersion).toEqual({ major: 2, minor: 2 });
    expect(booked.contract.responseSchema.parse(BOOKING_USAGE)).toEqual(
      BOOKING_USAGE,
    );
  });

  const [capture, returned] = BOOKING_USAGE.bookings[0].events;

  // Keep one-event totals consistent to isolate the movement kind and sign.
  it.each([
    [
      "a capture that gives money back",
      { settledAmountMc: -1, events: [{ ...capture, amountMc: -1 }] },
    ],
    [
      "a return that takes money",
      { settledAmountMc: 1, events: [{ ...returned, amountMc: 1 }] },
    ],
    [
      "a void as a movement, which moves no credits",
      {
        settledAmountMc: -1,
        events: [{ ...returned, kind: "void", amountMc: -1 }],
      },
    ],
    [
      "a line total its events do not add up to",
      { settledAmountMc: 1, events: [capture, returned] },
    ],
  ])("refuses %s", (_case, line) => {
    expect(
      booked.contract.responseSchema.safeParse({
        ...BOOKING_USAGE,
        bookings: [{ bookingId: "booking-7", ...line }],
      }).success,
    ).toBe(false);
  });

  it("reads a 2.1 answer as one with no bookings", () => {
    expect(
      booked.upgradeFromPreviousVersion.upgradeResponse(
        released21.responseSchema.parse(LEGACY_USAGE),
      ),
    ).toEqual(LEGACY_USAGE);
  });

  it.each([
    ["2.0", entry[2].versions[0].contract],
    ["2.1", released21],
  ])("gives a %s reader the same answer without bookings", (_v, reader) => {
    expect(reader.responseSchema.parse(BOOKING_USAGE)).toEqual(LEGACY_USAGE);
  });

  it("downgrades a return-only day to 1.0 with its negative total and no bookings", () => {
    const returnDay = {
      ...BOOKING_USAGE,
      window: { fromAtMs: 1_800_057_600_000, toAtMs: 1_800_144_000_000 },
      totals: {
        sandboxCount: 0,
        settledAmountMc: -31_983,
        days: [{ date: "2027-01-16", settledAmountMc: -31_983 }],
      },
      bookings: RETURN_DAY_COST.bookings,
    };

    const downgraded = entry[2].downgradePathsFromLatest[1].downgradeResponse(
      booked.contract.responseSchema.parse(returnDay),
    );
    if (!downgraded.ok) throw new Error("expected a 1.0 answer");

    const expected = {
      window: returnDay.window,
      coverage: "complete",
      nextCursor: null,
      totals: { settledAmountMc: -31_983, sandboxCount: 0 },
      sandboxes: [],
    };
    expect(downgraded.value).toStrictEqual(expected);
    expect(
      entry[1].versions[0].contract.responseSchema.parse(downgraded.value),
    ).toStrictEqual(expected);
  });
});

describe("host.usage.sandboxSummary@3.0", () => {
  const current = entry[3];
  const { contract: contractV3 } = current.versions[0];
  const rowPage = {
    ...request,
    page: { limit: 100, cursor: "row-cursor", sortBy: "charge" },
  } as const;
  const bookingPage = { limit: 1, cursor: "b".repeat(256) };

  it("registers separate and combined pages at 3.0", () => {
    expect(current.latestMinor).toBe(0);
    expect(contractV3.schemaVersion).toEqual({ major: 3, minor: 0 });

    for (const valid of [
      rowPage,
      { ...rowPage, page: null, bookingPage },
      { ...rowPage, bookingPage },
      { ...rowPage, page: null, sandboxId: "sandbox-1" },
    ]) {
      expect(contractV3.requestSchema.parse(valid)).toStrictEqual(valid);
    }
  });

  it.each([
    { bookingPage: { ...bookingPage, limit: 0 } },
    { bookingPage: { ...bookingPage, limit: 101 } },
    { bookingPage: { ...bookingPage, cursor: "b".repeat(257) } },
    { page: { ...rowPage.page, limit: 101 }, bookingPage },
    { page: null, sandboxId: "sandbox-1", bookingPage },
  ])("rejects invalid paging parameters %o", (change) => {
    expect(
      contractV3.requestSchema.safeParse({ ...rowPage, ...change }).success,
    ).toBe(false);
  });

  it.each([1, 2] as const)(
    "refuses to downgrade a booking page to major %s",
    (major) => {
      const downgrade = current.downgradePathsFromLatest[major];
      const paged = contractV3.requestSchema.parse({ ...rowPage, bookingPage });

      expect(downgrade.downgradeRequest(paged)).toMatchObject({
        ok: false,
        error: { code: "DOWNGRADE_UNSUPPORTED" },
      });
    },
  );

  it("reads a booking-only page with totals and a separate continuation", () => {
    const response = {
      ...BOOKING_USAGE,
      sortedBy: null,
      bookingCoverage: "complete",
      nextBookingCursor: "booking-cursor",
    };
    expect(contractV3.responseSchema.parse(response)).toStrictEqual(response);
  });

  it("upgrades an older answer without inferring booking coverage or a cursor", () => {
    const old =
      entry[2].versions[2].contract.responseSchema.parse(BOOKING_USAGE);
    const upgraded =
      current.versions[0].upgradeFromPreviousVersion.upgradeResponse(old);

    expect(contractV3.responseSchema.parse(upgraded)).toStrictEqual(
      BOOKING_USAGE,
    );
  });

  it.each([
    ["zero net", BOOKING_USAGE],
    [
      "a return-only day",
      {
        ...BOOKING_USAGE,
        window: { fromAtMs: 1_800_057_600_000, toAtMs: 1_800_144_000_000 },
        bookings: RETURN_DAY_COST.bookings,
        totals: {
          ...BOOKING_USAGE.totals,
          settledAmountMc: -31_983,
          days: [{ date: "2027-01-16", settledAmountMc: -31_983 }],
        },
      },
    ],
  ])(
    "downgrades %s with signed totals and the supported booking fields",
    (_case, response) => {
      const extended = contractV3.responseSchema.parse({
        ...response,
        bookingCoverage: "complete",
        nextBookingCursor: null,
      });

      const toV2 =
        current.downgradePathsFromLatest[2].downgradeResponse(extended);
      expect(toV2).toStrictEqual({ ok: true, value: response });
      if (!toV2.ok) throw new Error("expected a 2.2 answer");

      const { bookings: _bookings, ...legacy } = response;
      for (const minor of [0, 1] as const) {
        expect(
          entry[2].versions[minor].contract.responseSchema.parse(toV2.value),
        ).toStrictEqual(legacy);
      }

      expect(
        current.downgradePathsFromLatest[1].downgradeResponse(extended),
      ).toStrictEqual({
        ok: true,
        value: {
          window: response.window,
          coverage: response.coverage,
          totals: {
            settledAmountMc: response.totals.settledAmountMc,
            sandboxCount: response.totals.sandboxCount,
          },
          nextCursor: response.nextCursor,
          sandboxes: [],
        },
      });
    },
  );
});

describe("the account cost read with bookings", () => {
  it("keeps today's gross beside the net and the return that made them differ", () => {
    expect(userSandboxCostSchemaV2.parse(RETURN_DAY_COST)).toMatchObject(
      RETURN_DAY_COST,
    );
  });

  it("gives the released reader the gross figure and none of the new fields", () => {
    expect(userSandboxCostSchema.parse(RETURN_DAY_COST)).toEqual(LEGACY_COST);
  });
});
