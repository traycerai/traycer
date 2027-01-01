import { describe, expect, it } from "vitest";
import {
  sandboxBookingRequestSchema,
  sandboxBookingResponseSchema,
  sandboxBookingSchema,
  sandboxTermOfferSchema,
} from "@traycer/protocol/host/sandbox-booking";
import {
  sandboxCatalogueSchema,
  sandboxCreateAcceptedSchema,
  sandboxListResponseSchema,
  sandboxSummarySchema,
} from "@traycer/protocol/host/sandbox-control";
import {
  BOOKED_MAC_ROW,
  BOOKING_CATALOGUE,
  BOOKING_LIST,
  EMPTY_BOOKING,
  PENDING_BOOKING,
  PURCHASE_REQUEST,
  REUSE_REQUEST,
  TERM_OFFER,
} from "./__fixtures__/sandbox-booking";

const BOOKING = BOOKED_MAC_ROW.booking;
const HOURLY = { awakeMc: 1, suspendedMc: 1, stoppedMc: 1 };

describe("booking reads", () => {
  it("keeps a booked row and an empty booking on the list", () => {
    const list = sandboxListResponseSchema.parse(BOOKING_LIST);

    expect(list.sandboxes[0]?.booking).toStrictEqual(BOOKING);
    expect(list.bookings).toStrictEqual([EMPTY_BOOKING]);
  });

  it("reads one day and thirty day terms, and no other", () => {
    expect(sandboxBookingSchema.parse(BOOKING).termDays).toBe(1);
    expect(sandboxBookingSchema.parse(EMPTY_BOOKING)).toMatchObject({
      termDays: 30,
      amountMc: 674_945,
      sandboxId: null,
    });
    expect(
      sandboxBookingSchema.safeParse({ ...BOOKING, termDays: 7 }).success,
    ).toBe(false);
  });

  it("keeps auto-renew off apart from auto-renew unsaid", () => {
    const { autoRenew: _autoRenew, ...unsaid } = BOOKING;

    expect(sandboxBookingSchema.parse(unsaid)).not.toHaveProperty("autoRenew");
    expect(sandboxBookingSchema.parse(EMPTY_BOOKING).autoRenew).toBe(false);
    expect(
      sandboxBookingSchema.safeParse({ ...BOOKING, autoRenew: null }).success,
    ).toBe(false);
  });

  it("stops work exactly five minutes before the paid boundary", () => {
    for (const drift of [-1, 1]) {
      expect(
        sandboxBookingSchema.safeParse({
          ...BOOKING,
          workCutoffAt: BOOKING.workCutoffAt + drift,
        }).success,
      ).toBe(false);
    }
  });

  it("refuses timestamps in seconds", () => {
    const paidUntil = Math.floor(BOOKING.paidUntil / 1000);

    expect(
      sandboxBookingSchema.safeParse({
        ...BOOKING,
        paidUntil,
        workCutoffAt: paidUntil - 300_000,
        autoRenewChangeUntil: null,
      }).success,
    ).toBe(false);
    expect(
      sandboxTermOfferSchema.safeParse({
        ...TERM_OFFER,
        expiresAt: Math.floor(TERM_OFFER.expiresAt / 1000),
      }).success,
    ).toBe(false);
  });

  it("takes returns from mixed sources up to a target within the capture", () => {
    const returned = {
      termId: "term-1",
      capturedMc: 100,
      targetMc: 80,
      restoredMc: 50,
      newCreditsMc: 30,
    };
    const withReturns = (...returns: (typeof returned)[]) => ({
      ...BOOKING,
      returns,
    });

    expect(
      sandboxBookingSchema.parse(withReturns(returned)).returns,
    ).toStrictEqual([returned]);
    for (const change of [{ newCreditsMc: 31 }, { targetMc: 101 }]) {
      expect(
        sandboxBookingSchema.safeParse(withReturns({ ...returned, ...change }))
          .success,
      ).toBe(false);
    }
    expect(
      sandboxBookingSchema.safeParse(
        withReturns(returned, { ...returned, termId: "term-2" }),
      ).success,
    ).toBe(true);
    expect(
      sandboxBookingSchema.safeParse(withReturns(returned, returned)).success,
    ).toBe(false);
  });

  it("refuses an empty booking that does not say it has no sandbox", () => {
    const { sandboxId: _sandboxId, ...unsaid } = EMPTY_BOOKING;

    expect(sandboxBookingSchema.safeParse(unsaid).success).toBe(false);
  });

  it("refuses an attached booking in the standalone list", () => {
    expect(
      sandboxListResponseSchema.safeParse({
        ...BOOKING_LIST,
        bookings: [BOOKING],
      }).success,
    ).toBe(false);
  });

  it("pairs a row with its own booking and gives it no hourly price", () => {
    expect(sandboxSummarySchema.safeParse(BOOKED_MAC_ROW).success).toBe(true);
    expect(
      sandboxSummarySchema.safeParse({
        ...BOOKED_MAC_ROW,
        booking: { ...BOOKING, sandboxId: "another-sandbox" },
      }).success,
    ).toBe(false);
    expect(
      sandboxSummarySchema.safeParse({
        ...BOOKED_MAC_ROW,
        priceMcPerHour: HOURLY,
      }).success,
    ).toBe(false);
  });

  it("offers a flat term price beside the providers, never an hourly one", () => {
    expect(
      sandboxCatalogueSchema.parse(BOOKING_CATALOGUE).termOffers,
    ).toStrictEqual([TERM_OFFER]);
    expect(
      sandboxTermOfferSchema.safeParse({
        ...TERM_OFFER,
        priceMcPerHour: HOURLY,
      }).success,
    ).toBe(false);
  });
});

describe("booking requests", () => {
  it("reads a purchase and a reuse as written", () => {
    for (const request of [PURCHASE_REQUEST, REUSE_REQUEST]) {
      expect(sandboxBookingRequestSchema.parse(request)).toStrictEqual(request);
    }
  });

  it("reads a purchase paid by a team", () => {
    const request = {
      ...PURCHASE_REQUEST,
      quote: { ...TERM_OFFER, payer: { kind: "team", id: "team-1" } },
    };

    expect(sandboxBookingRequestSchema.parse(request)).toStrictEqual(request);
  });

  it("keeps a purchase's auto-renew unsaid or off", () => {
    const { autoRenew: _autoRenew, ...unsaid } = PURCHASE_REQUEST;

    for (const request of [unsaid, { ...unsaid, autoRenew: false }]) {
      expect(sandboxBookingRequestSchema.parse(request)).toStrictEqual(request);
    }
  });

  it.each([
    ["a fraction of a millicredit", { amountMc: 31_983.5 }],
    ["no amount", { amountMc: undefined }],
    ["a term not sold", { termDays: 7 }],
    ["a term not prepaid", { prepaid: false }],
    ["an unknown field", { discountMc: 1 }],
  ])("refuses a purchase quoting %s", (_name, change) => {
    expect(
      sandboxBookingRequestSchema.safeParse({
        ...PURCHASE_REQUEST,
        quote: { ...TERM_OFFER, ...change },
      }).success,
    ).toBe(false);
  });

  it.each([{ amountMc: 0 }, { autoRenew: false }])(
    "refuses a reuse carrying %o at either level",
    (extra) => {
      for (const request of [
        { ...REUSE_REQUEST, ...extra },
        { ...REUSE_REQUEST, quote: { ...REUSE_REQUEST.quote, ...extra } },
      ]) {
        expect(sandboxBookingRequestSchema.safeParse(request).success).toBe(
          false,
        );
      }
    },
  );
});

describe("a pending booking", () => {
  const { operation } = PENDING_BOOKING;

  it("is followed by payer and request id", () => {
    expect(sandboxBookingResponseSchema.parse(PENDING_BOOKING)).toStrictEqual(
      PENDING_BOOKING,
    );
    for (const change of [
      { payer: undefined },
      { clientRequestId: undefined },
      { clientRequestId: "" },
    ]) {
      expect(
        sandboxBookingResponseSchema.safeParse({
          operation: { ...operation, ...change },
        }).success,
      ).toBe(false);
    }
  });

  it.each([
    { sandboxId: "sandbox-1" },
    { sandboxId: null },
    { hostId: "host-1" },
    { hostId: null },
    { extra: true },
  ])("refuses one carrying %o", (extra) => {
    for (const response of [
      { ...PENDING_BOOKING, ...extra },
      { operation: { ...operation, ...extra } },
    ]) {
      expect(sandboxBookingResponseSchema.safeParse(response).success).toBe(
        false,
      );
    }
  });

  it("lets a reuse create but neither pay nor reserve", () => {
    const reuseAt = (step: string) =>
      sandboxBookingResponseSchema.safeParse({
        operation: { ...operation, kind: "reuse", step },
      }).success;

    expect(reuseAt("creating")).toBe(true);
    expect(reuseAt("paying")).toBe(false);
    expect(reuseAt("reserving")).toBe(false);
  });

  it("is not read as an accepted create", () => {
    expect(sandboxCreateAcceptedSchema.safeParse(PENDING_BOOKING).success).toBe(
      false,
    );
  });
});
