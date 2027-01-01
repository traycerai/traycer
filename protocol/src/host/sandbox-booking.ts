import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// Booking times are absolute Unix milliseconds. Reject seconds and microseconds
// rather than moving a charge or a work cutoff by three orders of magnitude.
const timestamp = lazySchema(() =>
  z.int().min(1_000_000_000_000).max(9_999_999_999_999),
);
const identifier = lazySchema(() => z.string().min(1).max(191).regex(/^\S+$/));
const payer = lazySchema(() =>
  z.strictObject({ kind: z.enum(["user", "team"]), id: identifier }),
);

// Booking keys are 36-character, hyphenated lowercase UUIDs. Reject aliases
// instead of normalizing differently on each side of the replay lookup.
const requestKey = lazySchema(() => z.uuid().lowercase());

// The disk is included. No rate or provider default participates in this price.
const term = lazySchema(() =>
  z.strictObject({
    model: identifier,
    region: identifier,
    termDays: z.union([z.literal(1), z.literal(30)]),
    priceRevision: identifier,
    amountMc: z.int().positive(),
  }),
);

/** The exact quote a caller accepts, including the payer and the price revision. */
const purchaseQuote = lazySchema(() =>
  z.strictObject({
    kind: z.literal("purchase"),
    quoteId: identifier,
    intent: z.strictObject({
      action: z.literal("create"),
      clientRequestId: requestKey,
      environmentId: identifier.nullable(),
    }),
    imageRevision: identifier,
    diskMb: z.int().positive(),
    payer,
    ...term.shape,
    prepaid: z.literal(true),
    expiresAt: timestamp,
  }),
);
const reuseClaim = lazySchema(() =>
  z.strictObject({
    kind: z.literal("reuse"),
    payer,
    bookingId: identifier,
    generation: z.int().nonnegative(),
  }),
);

// A reuse offer displays zero. The claim itself carries no price.
export const sandboxTermOfferSchema = lazySchema(() =>
  z.union([purchaseQuote, reuseClaim.extend({ amountMc: z.literal(0) })]),
);
export type SandboxTermOffer = z.infer<typeof sandboxTermOfferSchema>;

// One cumulative target per term. A gap is still owed. An expired source
// can be made whole with new credits, including after a partial restoration.
const termReturn = lazySchema(() =>
  z
    .strictObject({
      termId: identifier,
      capturedMc: z.int().positive(),
      targetMc: z.int().positive(),
      restoredMc: z.int().nonnegative(),
      newCreditsMc: z.int().nonnegative(),
      outstandingMc: z.int().nonnegative(),
    })
    .refine(
      (r) =>
        r.restoredMc + r.newCreditsMc + r.outstandingMc === r.targetMc &&
        r.targetMc <= r.capturedMc,
    ),
);

const termReturns = lazySchema(() =>
  z
    .array(termReturn)
    .readonly()
    .refine(
      (items) => new Set(items.map((r) => r.termId)).size === items.length,
    ),
);

/**
 * A booking belongs to the payer even when sandboxId is explicitly null.
 * paidUntil is the customer's entitlement, independent of provider read-back.
 * Missing autoRenew means unknown. False is an explicit preference. The server
 * supplies the change deadline for the next charge, not a client-side lead.
 */
export const sandboxBookingSchema = lazySchema(() =>
  z
    .strictObject({
      bookingId: identifier,
      generation: z.int().nonnegative(),
      payer,
      status: z.enum(["pending", "active", "ending", "ended", "failed"]),
      sandboxId: identifier.nullable(),
      ...term.shape,
      paidUntil: timestamp.nullable(),
      workCutoffAt: timestamp.nullable(),
      autoRenew: z.boolean().optional(),
      autoRenewChangeUntil: timestamp.nullable(),
      returns: termReturns,
    })
    .refine((b) => {
      if (b.paidUntil === null)
        return (
          (b.status === "pending" || b.status === "failed") &&
          b.workCutoffAt === null &&
          b.autoRenewChangeUntil === null
        );
      return (
        b.workCutoffAt === b.paidUntil - 5 * 60_000 &&
        (b.autoRenewChangeUntil === null ||
          b.autoRenewChangeUntil <= b.workCutoffAt)
      );
    }),
);
export type SandboxBooking = z.infer<typeof sandboxBookingSchema>;

// These account reads include history, even for a purchase that never had a row.
export const sandboxBookingListSchema = lazySchema(() =>
  z.object({ bookings: z.array(sandboxBookingSchema) }),
);
export const sandboxBookingReadSchema = lazySchema(() =>
  z.object({ booking: sandboxBookingSchema }),
);

/**
 * Replay the unchanged request under (quote.payer, clientRequestId). Expiry
 * applies at first acceptance. A reuse is free, names the generation being
 * claimed and never changes renewal. Reject any extra price or preference,
 * even zero or false, instead of silently stripping it.
 */
export const sandboxBookingRequestSchema = lazySchema(() => {
  const fields = {
    os: z.literal("macos"),
    clientRequestId: requestKey,
    displayName: z.string().min(1).max(191),
    environmentId: identifier.nullable(),
  };
  return z.union([
    z
      .strictObject({
        ...fields,
        quote: purchaseQuote,
        autoRenew: z.boolean().optional(),
      })
      .refine(
        ({ quote, clientRequestId, environmentId }) =>
          quote.intent.clientRequestId === clientRequestId &&
          quote.intent.environmentId === environmentId,
      ),
    z.strictObject({ ...fields, quote: reuseClaim }),
  ]);
});
export type SandboxBookingRequest = z.infer<typeof sandboxBookingRequestSchema>;

// Follow by operation id. Only recovery of a lost answer uses the original
// request key. Both reads are payer-private and must be served with no-store.
export const sandboxBookingPollSchema = lazySchema(() =>
  z.strictObject({ operationId: identifier }),
);
export const sandboxBookingRecoverySchema = lazySchema(() =>
  z.strictObject({ payer, clientRequestId: requestKey }),
);

/**
 * Pending means poll again, never submit a second purchase. Only a successful
 * operation supplies a row and host. A final failure can still owe credits.
 */
export const sandboxBookingResponseSchema = lazySchema(() => {
  const identity = {
    operationId: identifier,
    payer,
    clientRequestId: requestKey,
    bookingId: identifier,
  };
  const kind = z.enum(["purchase", "reuse"]);
  const failed = {
    ...identity,
    status: z.literal("failed"),
    retryable: z.literal(false),
  };
  return z.strictObject({
    operation: z.union([
      z
        .strictObject({
          ...identity,
          kind,
          status: z.literal("pending"),
          code: z.literal("booking_pending"),
          retryable: z.literal(true),
          step: z.enum(["paying", "reserving", "creating"]),
        })
        .refine((op) => op.kind === "purchase" || op.step === "creating"),
      z.strictObject({
        ...identity,
        kind,
        status: z.literal("succeeded"),
        code: z.literal("sandbox_created"),
        retryable: z.literal(false),
        sandboxId: identifier,
        hostId: identifier,
      }),
      z.strictObject({
        ...failed,
        kind: z.literal("reuse"),
        code: z.literal("booking_taken"),
        message: z.string().min(1),
      }),
      z.strictObject({
        ...failed,
        kind: z.literal("purchase"),
        code: z.enum(["payment_failed", "reservation_failed", "create_failed"]),
        returns: termReturns,
      }),
      z.strictObject({
        ...failed,
        kind: z.literal("reuse"),
        code: z.literal("create_failed"),
      }),
    ]),
  });
});
export type SandboxBookingResponse = z.infer<
  typeof sandboxBookingResponseSchema
>;

// Each entry is a settled movement on its effective date. A return reduces
// spend only by the newly restored or granted delta, never the amount owed.
const bookingMovement = lazySchema(() => {
  const identity = {
    termId: identifier,
    receiptId: identifier,
    effectiveAtMs: timestamp,
  };
  return z.union([
    z.strictObject({
      ...identity,
      kind: z.literal("capture"),
      amountMc: z.int().positive(),
    }),
    z.strictObject({
      ...identity,
      kind: z.literal("return"),
      amountMc: z.int().negative(),
    }),
  ]);
});

/** One line per booking in the window, even when fully reversed. */
export const sandboxBookingUsageSchema = lazySchema(() =>
  z
    .strictObject({
      bookingId: identifier,
      settledAmountMc: z.int(),
      events: z.array(bookingMovement).min(1),
    })
    .refine(
      (line) =>
        line.events.reduce(
          (sum, event) => sum + BigInt(event.amountMc),
          BigInt(0),
        ) === BigInt(line.settledAmountMc),
    ),
);
