import { describe, expect, it } from "vitest";
import {
  sandboxBookingListSchema,
  sandboxBookingPollSchema,
  sandboxBookingPollResponseSchema,
  sandboxBookingReadSchema,
  sandboxBookingReceiptSchema,
  sandboxBookingRecoverySchema,
  sandboxBookingRequestSchema,
  sandboxBookingResponseSchema,
  sandboxBookingSchema,
  sandboxMacCostSchema,
  sandboxTermOfferSchema,
} from "@traycer/protocol/host/sandbox-booking";
import {
  sandboxCatalogueSchema,
  sandboxCreateAcceptedSchema,
  sandboxListResponseSchema,
  sandboxSummarySchema,
} from "@traycer/protocol/host/sandbox-control";
import {
  ACCESS_ORDER,
  ACCESS_REFUSAL,
  AGENT_PURCHASE_REQUEST,
  BALANCE_REFUSAL,
  BOOKED_MAC_ROW,
  BOOKING_CATALOGUE,
  BOOKING_HISTORY,
  BOOKING_LIST,
  COMPLETED_BOOKING,
  EMPTY_BOOKING,
  FAILED_PURCHASE,
  FREE_RETRY_BOOKING,
  LIMIT_REFUSAL,
  LOST_REUSE,
  PARTIAL_RETURN,
  PENDING_BOOKING,
  PENDING_ORDER,
  PURCHASE_REQUEST,
  REUSE_OFFER,
  REUSE_REQUEST,
  SETTLED_RETURN,
  STOCK_ORDER,
  STOCK_REFUSAL,
  STARTING_POLL,
  TERM_OFFER,
  VOIDED_BOOKING,
  VOIDED_PURCHASE,
} from "./__fixtures__/sandbox-booking";

const BOOKING = BOOKED_MAC_ROW.booking;
const HOURLY = { awakeMc: 1, suspendedMc: 1, stoppedMc: 1 };
const OTHER_REQUEST_ID = "0f3b2c1a-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const BAD_KEYS = [
  undefined,
  "",
  "request-3",
  OTHER_REQUEST_ID.toUpperCase(),
  OTHER_REQUEST_ID.replaceAll("-", ""),
];
const RETURNED = {
  termId: "term-1",
  capturedMc: 100,
  targetMc: 80,
  restoredMc: 50,
  newCreditsMc: 20,
  voidedMc: 0,
  outstandingMc: 10,
};
const BAD_RETURNS = [
  { ...RETURNED, voidedMc: undefined },
  { ...RETURNED, outstandingMc: undefined },
  { ...RETURNED, outstandingMc: 9 },
  { ...RETURNED, outstandingMc: 11 },
  // These add up to the target, so only the named amount or bound is wrong.
  { ...RETURNED, newCreditsMc: 31, outstandingMc: -1 },
  { ...RETURNED, restoredMc: 61, voidedMc: -1, outstandingMc: 0 },
  { ...RETURNED, targetMc: 101, outstandingMc: 31 },
];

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

  it("takes returns from mixed sources and says what is still owed", () => {
    const withReturns = (...returns: object[]) => ({ ...BOOKING, returns });

    expect(
      sandboxBookingSchema.parse(withReturns(RETURNED)).returns,
    ).toStrictEqual([RETURNED]);
    expect(
      sandboxBookingSchema.safeParse(
        withReturns({ ...RETURNED, voidedMc: 10, outstandingMc: 0 }),
      ).success,
    ).toBe(true);
    for (const returned of BAD_RETURNS) {
      expect(
        sandboxBookingSchema.safeParse(withReturns(returned)).success,
      ).toBe(false);
    }
    expect(
      sandboxBookingSchema.safeParse(
        withReturns(RETURNED, { ...RETURNED, termId: "term-2" }),
      ).success,
    ).toBe(true);
    expect(
      sandboxBookingSchema.safeParse(withReturns(RETURNED, RETURNED)).success,
    ).toBe(false);
  });

  it("keeps the amount still owed when only part of a return was voided", () => {
    const partial = { ...RETURNED, voidedMc: 5, outstandingMc: 5 };
    const booking = sandboxBookingSchema.parse({
      ...BOOKING,
      returns: [partial],
    });

    expect(booking.returns).toStrictEqual([partial]);
  });

  it("keeps a voided return on the retained booking", () => {
    const list = sandboxListResponseSchema.parse({
      ...BOOKING_LIST,
      bookings: [VOIDED_BOOKING],
    });

    expect(list.bookings).toStrictEqual([VOIDED_BOOKING]);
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

  it("offers a flat term price and a free reuse, never an hourly one", () => {
    const { termOffers } = sandboxCatalogueSchema.parse(BOOKING_CATALOGUE);

    expect(termOffers).toStrictEqual(BOOKING_CATALOGUE.termOffers);
    for (const offer of [
      { ...TERM_OFFER, priceMcPerHour: HOURLY },
      { ...TERM_OFFER, quoteId: undefined },
      { ...TERM_OFFER, imageRevision: undefined },
      { ...TERM_OFFER, diskMb: undefined },
      { ...TERM_OFFER, intent: undefined },
      { ...REUSE_OFFER, amountMc: 1 },
      { ...REUSE_OFFER, amountMc: undefined },
    ]) {
      expect(sandboxTermOfferSchema.safeParse(offer).success).toBe(false);
    }
  });

  it("reads past bookings as a list and one at a time", () => {
    const one = { booking: BOOKING_HISTORY.bookings[1] };

    expect(sandboxBookingListSchema.parse(BOOKING_HISTORY)).toStrictEqual(
      BOOKING_HISTORY,
    );
    expect(sandboxBookingReadSchema.parse(one)).toStrictEqual(one);
    expect(sandboxBookingListSchema.safeParse({}).success).toBe(false);
    expect(sandboxBookingReadSchema.safeParse({}).success).toBe(false);
  });
});

describe("booking receipt", () => {
  const { booking } = BOOKED_MAC_ROW;
  const receipt = {
    bookingId: booking.bookingId,
    coverage: "complete",
    sandboxLabel: "Build Mac",
  };
  const term = {
    termId: "term-1",
    ordinal: 1,
    model: booking.model,
    region: booking.region,
    termDays: booking.termDays,
    wallet: { kind: "team", teamName: "Build team" },
    paidFromMs: null,
    paidUntilMs: null,
    returnReason: null,
  };

  it.each([
    { status: "pending", termStatus: { state: "pending" } },
    { status: "failed", termStatus: { state: "refused", reason: "balance" } },
  ])(
    "reads a $termStatus.state term without charge fields",
    ({ status, termStatus }) => {
      const unpaid = { ...term, ...termStatus };
      const answer = { ...receipt, status, terms: [unpaid] };

      expect(sandboxBookingReceiptSchema.parse(answer)).toStrictEqual(answer);
      expect(
        sandboxBookingReceiptSchema.safeParse({
          ...answer,
          terms: [{ ...unpaid, capturedMc: 0 }],
        }).success,
      ).toBe(false);
    },
  );

  it("uses unknown for a future refusal reason", () => {
    const refused = { ...term, state: "refused" };
    expect(
      sandboxBookingReceiptSchema.parse({
        ...receipt,
        status: "failed",
        terms: [{ ...refused, reason: "future_refusal" }],
      }),
    ).toStrictEqual({
      ...receipt,
      status: "failed",
      terms: [{ ...refused, reason: "unknown" }],
    });
  });

  const restored = {
    kind: "restored",
    amountMc: 25,
    receiptId: "restore-1",
    paidAtMs: booking.paidUntil,
    destination: "original",
    expiry: { kind: "at", atMs: booking.paidUntil + 86_400_000 },
  };
  const granted = {
    ...restored,
    kind: "granted",
    amountMc: 15,
    receiptId: "grant-1",
    destination: "free_plan",
    expiry: { kind: "none" },
  };
  const voided = {
    kind: "void",
    amountMc: 10,
    voidedAtMs: booking.paidUntil,
    reason: "promo_expired_or_revoked",
  };
  const outstanding = { kind: "outstanding", amountMc: 50 };
  const source = {
    source: "bonus",
    capturedMc: booking.amountMc,
    effects: [restored, granted, voided, outstanding],
  };
  const captured = {
    ...term,
    state: "captured",
    paidFromMs: BOOKED_MAC_ROW.createdAt,
    paidUntilMs: booking.paidUntil,
    returnReason: "mac_loss",
    capturedAtMs: BOOKED_MAC_ROW.createdAt,
    capturedMc: booking.amountMc,
    returns: {
      targetMc: 100,
      restoredMc: 25,
      grantedMc: 15,
      voidedMc: 10,
      outstandingMc: 50,
      pending: true,
    },
    sources: [source],
  };
  const capturedReceipt = { ...receipt, status: "ended", terms: [captured] };

  it("keeps captured source and return details and requires the return balance to add up", () => {
    expect(sandboxBookingReceiptSchema.parse(capturedReceipt)).toStrictEqual(
      capturedReceipt,
    );
    expect(
      sandboxBookingReceiptSchema.safeParse({
        ...capturedReceipt,
        terms: [
          { ...captured, returns: { ...captured.returns, outstandingMc: 49 } },
        ],
      }).success,
    ).toBe(false);
  });

  it.each(["future_reason", "payer_deleted"])(
    "uses unknown for unrecognized source evidence, including void reason %s",
    (reason) => {
      const effects = [
        { ...restored, destination: "future_destination" },
        granted,
        { ...voided, reason },
        outstanding,
      ];
      const answer = {
        ...capturedReceipt,
        terms: [
          {
            ...captured,
            returnReason: "future_return",
            sources: [{ ...source, source: "future_source", effects }],
          },
        ],
      };

      expect(sandboxBookingReceiptSchema.parse(answer)).toStrictEqual({
        ...capturedReceipt,
        terms: [
          {
            ...captured,
            returnReason: "unknown",
            sources: [
              {
                ...source,
                source: "unknown",
                effects: [
                  { ...restored, destination: "unknown" },
                  granted,
                  { ...voided, reason: "unknown" },
                  outstanding,
                ],
              },
            ],
          },
        ],
      });
    },
  );
});

describe("Mac cost read", () => {
  const { booking } = BOOKED_MAC_ROW;
  const bounds = {
    paidUntilMs: booking.paidUntil,
    workCutoffAtMs: booking.workCutoffAt,
  };

  it.each([
    { state: "covered", ...bounds },
    { state: "ending", ...bounds },
    { state: "uncertain" },
    {
      state: "kept",
      diskHourlyMc: 0,
      keptUntilMs: booking.paidUntil + 86_400_000,
    },
  ])("reads the $state state", (cost) => {
    expect(sandboxMacCostSchema.parse(cost)).toStrictEqual(cost);
  });
});

describe("booking requests", () => {
  it("reads a purchase and a reuse as written", () => {
    for (const request of [PURCHASE_REQUEST, REUSE_REQUEST]) {
      expect(sandboxBookingRequestSchema.parse(request)).toStrictEqual(request);
    }
  });

  it("reads a purchase paid personally, by a team or through a seat", () => {
    const payingWith = (payer: object) => ({
      ...PURCHASE_REQUEST,
      quote: { ...TERM_OFFER, payer },
    });
    const userId = OTHER_REQUEST_ID;
    const teamId = OTHER_REQUEST_ID;

    for (const payer of [
      { kind: "personal", userId },
      { kind: "team", teamId },
      { kind: "member", userId, teamId },
    ]) {
      expect(
        sandboxBookingRequestSchema.parse(payingWith(payer)),
      ).toStrictEqual(payingWith(payer));
    }
    for (const payer of [
      { kind: "user", id: userId },
      { kind: "personal", userId: userId.toUpperCase() },
      { kind: "personal", userId, teamId },
      { kind: "team", teamId: "team-1" },
      { kind: "member", userId },
      { kind: "member", teamId },
    ]) {
      expect(
        sandboxBookingRequestSchema.safeParse(payingWith(payer)).success,
      ).toBe(false);
    }
  });

  it("binds a purchase to the task its quote was made for", () => {
    const forTasks = (
      quoted: string | null | undefined,
      asked: string | null | undefined,
    ) => ({
      ...PURCHASE_REQUEST,
      createdByTaskId: asked,
      quote: {
        ...TERM_OFFER,
        intent: { ...TERM_OFFER.intent, createdByTaskId: quoted },
      },
    });

    for (const task of [null, "Task_3-".padEnd(64, "a")]) {
      expect(
        sandboxBookingRequestSchema.parse(forTasks(task, task)),
      ).toStrictEqual(forTasks(task, task));
    }
    for (const request of [
      forTasks("task-3", "task-4"),
      forTasks("task-3", null),
      forTasks(undefined, "task-3"),
      forTasks("task-3", undefined),
      ...["", "task 3", "task.3", "a".repeat(65)].map((task) =>
        forTasks(task, task),
      ),
    ]) {
      expect(sandboxBookingRequestSchema.safeParse(request).success).toBe(
        false,
      );
    }
  });

  it("accepts a chat id only on a purchase with an originating task", () => {
    for (const agentId of [
      "c",
      AGENT_PURCHASE_REQUEST.agentId,
      "c".repeat(64),
    ]) {
      const request = { ...AGENT_PURCHASE_REQUEST, agentId };
      expect(sandboxBookingRequestSchema.parse(request)).toStrictEqual(request);
    }
    for (const invalid of [
      {
        ...AGENT_PURCHASE_REQUEST,
        createdByTaskId: null,
        quote: {
          ...TERM_OFFER,
          intent: { ...TERM_OFFER.intent, createdByTaskId: null },
        },
      },
      { ...REUSE_REQUEST, agentId: AGENT_PURCHASE_REQUEST.agentId },
      ...["", "c".repeat(65), null, 3].map((agentId) => ({
        ...PURCHASE_REQUEST,
        agentId,
      })),
    ]) {
      expect(sandboxBookingRequestSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("keeps a purchase's auto-renew unsaid or off", () => {
    const { autoRenew: _autoRenew, ...unsaid } = PURCHASE_REQUEST;

    for (const request of [unsaid, { ...unsaid, autoRenew: false }]) {
      expect(sandboxBookingRequestSchema.parse(request)).toStrictEqual(request);
    }
  });

  it("takes a purchase only for the create its quote was made for", () => {
    const { intent } = TERM_OFFER;
    const quoting = (change: object) => ({
      ...PURCHASE_REQUEST,
      quote: { ...TERM_OFFER, intent: { ...intent, ...change } },
    });
    const inEnvironment = {
      ...quoting({ environmentId: "environment-1" }),
      environmentId: "environment-1",
    };

    expect(sandboxBookingRequestSchema.parse(inEnvironment)).toStrictEqual(
      inEnvironment,
    );
    for (const change of [
      { clientRequestId: OTHER_REQUEST_ID },
      { environmentId: "environment-2" },
      { action: "start" },
    ]) {
      expect(
        sandboxBookingRequestSchema.safeParse(quoting(change)).success,
      ).toBe(false);
    }
  });

  it.each(BAD_KEYS)("refuses the request key %s", (clientRequestId) => {
    // The quote names the same key, so only its form can refuse the purchase.
    const purchase = {
      ...PURCHASE_REQUEST,
      clientRequestId,
      quote: {
        ...TERM_OFFER,
        intent: { ...TERM_OFFER.intent, clientRequestId },
      },
    };

    for (const request of [purchase, { ...REUSE_REQUEST, clientRequestId }]) {
      expect(sandboxBookingRequestSchema.safeParse(request).success).toBe(
        false,
      );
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

describe("booking answers", () => {
  const { operation } = PENDING_BOOKING;
  const answers = [
    PENDING_BOOKING,
    COMPLETED_BOOKING,
    LOST_REUSE,
    FAILED_PURCHASE,
    VOIDED_PURCHASE,
  ];
  const parsesWith = (answer: object, change: object) =>
    sandboxBookingResponseSchema.safeParse({
      ...answer,
      ...change,
    }).success;

  it("reads pending, succeeded, lost and failed as written", () => {
    for (const answer of answers) {
      expect(sandboxBookingResponseSchema.parse(answer)).toStrictEqual(answer);
    }
  });

  it.each(BAD_KEYS)("refuses an answer keyed %s", (clientRequestId) => {
    for (const answer of answers) {
      expect(
        parsesWith(answer, {
          operation: { ...answer.operation, clientRequestId },
        }),
      ).toBe(false);
    }
  });

  it.each([
    ["pending without its operation", PENDING_BOOKING, { operationId: "" }],
    ["pending without a payer", PENDING_BOOKING, { payer: undefined }],
    ["pending without a code", PENDING_BOOKING, { code: undefined }],
    ["pending as final", PENDING_BOOKING, { retryable: false }],
    ["pending with a sandbox", PENDING_BOOKING, { sandboxId: "sandbox-1" }],
    ["pending with a null sandbox", PENDING_BOOKING, { sandboxId: null }],
    ["pending with a host", PENDING_BOOKING, { hostId: "host-1" }],
    ["pending with a null host", PENDING_BOOKING, { hostId: null }],
    ["pending with an unknown field", PENDING_BOOKING, { extra: true }],
    ["succeeded without a sandbox", COMPLETED_BOOKING, { sandboxId: null }],
    ["succeeded without a host", COMPLETED_BOOKING, { hostId: undefined }],
    ["succeeded as retryable", COMPLETED_BOOKING, { retryable: true }],
    ["lost as retryable", LOST_REUSE, { retryable: true }],
    ["lost with a sandbox", LOST_REUSE, { sandboxId: "sandbox-1" }],
    ["failed as retryable", FAILED_PURCHASE, { retryable: true }],
    ["failed with a host", FAILED_PURCHASE, { hostId: "host-1" }],
  ])("refuses %s", (_name, answer, change) => {
    expect(
      parsesWith(answer, { operation: { ...answer.operation, ...change } }),
    ).toBe(false);
  });

  it("refuses a field beside the operation", () => {
    expect(parsesWith(PENDING_BOOKING, { sandboxId: null })).toBe(false);
  });

  it("owes the one whole capture after a failed reservation", () => {
    const [owed] = FAILED_PURCHASE.operation.returns;
    const returning = (code: string, returns: object[]) =>
      parsesWith(FAILED_PURCHASE, {
        operation: { ...FAILED_PURCHASE.operation, code, returns },
      });

    for (const returns of [
      [],
      [owed, { ...owed, termId: "term-4" }],
      // 983 short of the capture, with the amounts adjusted to match.
      [{ ...owed, targetMc: 31_000, outstandingMc: 1_000 }],
      [{ ...owed, outstandingMc: 0 }],
    ]) {
      expect(returning("reservation_failed", returns)).toBe(false);
    }
    for (const code of ["payment_failed", "create_failed"]) {
      expect(returning(code, [])).toBe(true);
      expect(returning(code, [owed])).toBe(false);
    }
  });

  it("lets a reuse create but neither pay nor reserve", () => {
    const reuseAt = (step: string) =>
      parsesWith(PENDING_BOOKING, {
        operation: { ...operation, kind: "reuse", step },
      });

    expect(reuseAt("creating")).toBe(true);
    expect(reuseAt("paying")).toBe(false);
    expect(reuseAt("reserving")).toBe(false);
  });

  it("reads an unassigned order without paid dates and keeps the free offer on its own booking", () => {
    const bookings = [PENDING_ORDER, FREE_RETRY_BOOKING];
    expect(sandboxBookingListSchema.parse({ bookings }).bookings).toStrictEqual(
      bookings,
    );
    expect(
      sandboxBookingReadSchema.parse({ booking: PENDING_ORDER }).booking,
    ).toStrictEqual(PENDING_ORDER);
    for (const change of [
      { clientRequestId: OTHER_REQUEST_ID },
      { kind: "reuse" },
      { cleanupPending: undefined },
    ]) {
      expect(
        sandboxBookingSchema.safeParse({
          ...PENDING_ORDER,
          operation: { ...PENDING_ORDER.operation, ...change },
        }).success,
      ).toBe(false);
    }
  });

  it("allows cleanup without offering a retry until it finishes", () => {
    const cleaning = {
      ...FREE_RETRY_BOOKING,
      operation: {
        ...FREE_RETRY_BOOKING.operation,
        cleanupPending: true,
        retryOffer: null,
      },
    };
    expect(sandboxBookingSchema.parse(cleaning)).toStrictEqual(cleaning);
    for (const change of [
      { cleanupPending: true },
      { chargeSettled: false },
      { retryOffer: { ...REUSE_OFFER, amountMc: 1 } },
      {
        retryOffer: { ...REUSE_OFFER, generation: REUSE_OFFER.generation + 1 },
      },
      { retryOffer: { ...REUSE_OFFER, bookingId: "booking-other" } },
      {
        retryOffer: {
          ...REUSE_OFFER,
          payer: { kind: "user", id: "different-user" },
        },
      },
    ]) {
      expect(
        sandboxBookingSchema.safeParse({
          ...FREE_RETRY_BOOKING,
          operation: { ...FREE_RETRY_BOOKING.operation, ...change },
        }).success,
      ).toBe(false);
    }
  });

  it("rejects incomplete progress on pending and failed replies", () => {
    for (const partial of [
      { ...PENDING_BOOKING.operation, chargeSettled: false },
      { ...FAILED_PURCHASE.operation, retryOffer: null },
    ]) {
      expect(
        sandboxBookingResponseSchema.safeParse({ operation: partial }).success,
      ).toBe(false);
    }
  });

  it("accepts starting purchase and reuse on keyed and poll responses", () => {
    const keyed = (kind: "purchase" | "reuse") => ({
      operation: {
        ...STARTING_POLL.operation,
        kind,
        clientRequestId: PURCHASE_REQUEST.clientRequestId,
      },
    });
    const pollReuse = {
      operation: { ...STARTING_POLL.operation, kind: "reuse" },
    };

    expect(sandboxBookingPollResponseSchema.parse(STARTING_POLL)).toStrictEqual(
      STARTING_POLL,
    );
    expect(sandboxBookingPollResponseSchema.parse(pollReuse)).toStrictEqual(
      pollReuse,
    );
    expect(sandboxBookingResponseSchema.parse(keyed("purchase"))).toStrictEqual(
      keyed("purchase"),
    );
    expect(sandboxBookingResponseSchema.parse(keyed("reuse"))).toStrictEqual(
      keyed("reuse"),
    );
    expect(
      sandboxBookingPollResponseSchema.safeParse(keyed("purchase")).success,
    ).toBe(false);
    expect(
      sandboxBookingPollResponseSchema.safeParse({
        ...STARTING_POLL,
        clientRequestId: PURCHASE_REQUEST.clientRequestId,
      }).success,
    ).toBe(false);
  });

  it("reads definitive payment refusals with settled progress", () => {
    expect(sandboxBookingResponseSchema.parse(BALANCE_REFUSAL)).toStrictEqual(
      BALANCE_REFUSAL,
    );
    expect(sandboxBookingResponseSchema.parse(LIMIT_REFUSAL)).toStrictEqual(
      LIMIT_REFUSAL,
    );
    expect(
      sandboxBookingResponseSchema.safeParse({
        ...BALANCE_REFUSAL,
        operation: { ...BALANCE_REFUSAL.operation, paymentRefusal: "other" },
      }).success,
    ).toBe(false);
  });

  it.each([
    { answer: STOCK_REFUSAL, booking: STOCK_ORDER },
    { answer: ACCESS_REFUSAL, booking: ACCESS_ORDER },
  ])(
    "keeps $answer.operation.paymentRefusal on recovery and a second computer",
    ({ answer, booking }) => {
      expect(sandboxBookingResponseSchema.parse(answer)).toStrictEqual(answer);
      const { clientRequestId: _key, ...operation } = answer.operation;
      expect(
        sandboxBookingPollResponseSchema.parse({ operation }),
      ).toStrictEqual({ operation });
      expect(sandboxBookingReadSchema.parse({ booking }).booking).toStrictEqual(
        booking,
      );
      expect(
        sandboxBookingListSchema.parse({ bookings: [booking] }).bookings,
      ).toStrictEqual([booking]);
    },
  );

  it("round trips partial and settled returns through keyed, poll and booking reads", () => {
    for (const returned of [PARTIAL_RETURN, SETTLED_RETURN]) {
      const operation = {
        ...FAILED_PURCHASE.operation,
        returns: [returned],
      };
      const { clientRequestId: _clientRequestId, ...pollOperation } = operation;
      const booking = {
        ...BOOKING_HISTORY.bookings[1],
        returns: [returned],
      };

      expect(sandboxBookingResponseSchema.parse({ operation })).toStrictEqual({
        operation,
      });
      expect(
        sandboxBookingPollResponseSchema.parse({ operation: pollOperation }),
      ).toStrictEqual({ operation: pollOperation });
      expect(
        sandboxBookingListSchema.parse({ bookings: [booking] }).bookings,
      ).toStrictEqual([booking]);
      expect(sandboxBookingReadSchema.parse({ booking }).booking).toStrictEqual(
        booking,
      );
    }
  });

  it("is polled by operation and recovered by payer and request key", () => {
    const poll = { operationId: operation.operationId };
    const recovery = {
      payer: operation.payer,
      clientRequestId: operation.clientRequestId,
    };

    expect(sandboxBookingPollSchema.parse(poll)).toStrictEqual(poll);
    expect(sandboxBookingRecoverySchema.parse(recovery)).toStrictEqual(
      recovery,
    );
    for (const bad of [{}, { operationId: "" }, { ...poll, ...recovery }]) {
      expect(sandboxBookingPollSchema.safeParse(bad).success).toBe(false);
    }
    for (const bad of [
      { ...recovery, payer: undefined },
      { ...recovery, ...poll },
      ...BAD_KEYS.map((clientRequestId) => ({ ...recovery, clientRequestId })),
    ]) {
      expect(sandboxBookingRecoverySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("is not read as an accepted create", () => {
    expect(sandboxCreateAcceptedSchema.safeParse(PENDING_BOOKING).success).toBe(
      false,
    );
  });
});
