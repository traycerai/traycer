import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// Booking times are absolute Unix milliseconds. Reject seconds and microseconds
// rather than moving a charge or a work cutoff by three orders of magnitude.
const timestamp = lazySchema(() =>
  z.int().min(1_000_000_000_000).max(9_999_999_999_999),
);
const identifier = lazySchema(() => z.string().min(1).max(191).regex(/^\S+$/));
// A member's personal booking remains theirs after the funding team is gone.
// Free reuse and recovery identify the owner, without selecting a wallet.
const payer = lazySchema(() =>
  z.strictObject({ kind: z.enum(["user", "team"]), id: identifier }),
);

// Booking keys are 36-character, hyphenated lowercase UUIDs. Reject aliases
// instead of normalizing differently on each side of the replay lookup.
const uuid = lazySchema(() => z.uuid().lowercase());

const purchasePayer = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("personal"), userId: uuid }),
    z.strictObject({ kind: z.literal("team"), teamId: uuid }),
    z.strictObject({ kind: z.literal("member"), userId: uuid, teamId: uuid }),
  ]),
);
const createdByTaskId = lazySchema(() =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/u)
    .nullable(),
);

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
      clientRequestId: uuid,
      environmentId: identifier.nullable(),
      createdByTaskId,
    }),
    imageRevision: identifier,
    diskMb: z.int().positive(),
    payer: purchasePayer,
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
// can be made whole with new credits (grantedMc in the credit service).
// A deleted wallet voids the unpaid remainder without a credit movement.
const termReturn = lazySchema(() =>
  z
    .strictObject({
      termId: identifier,
      capturedMc: z.int().positive(),
      targetMc: z.int().positive(),
      restoredMc: z.int().nonnegative(),
      newCreditsMc: z.int().nonnegative(),
      voidedMc: z.int().nonnegative(),
      outstandingMc: z.int().nonnegative(),
    })
    .refine(
      (r) =>
        r.restoredMc + r.newCreditsMc + r.voidedMc + r.outstandingMc ===
          r.targetMc &&
        (r.voidedMc === 0 || r.outstandingMc === 0) &&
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
 * Replay under the booking owner and clientRequestId. On first acceptance
 * the server checks the task and wallet against the issued quote. Expiry
 * applies at first acceptance. A reuse is free, names the generation being
 * claimed and never changes renewal. Reject any extra price or preference,
 * even zero or false, instead of silently stripping it.
 */
export const sandboxBookingRequestSchema = lazySchema(() => {
  const fields = {
    os: z.literal("macos"),
    clientRequestId: uuid,
    displayName: z.string().min(1).max(191),
    environmentId: identifier.nullable(),
  };
  return z.union([
    z
      .strictObject({
        ...fields,
        createdByTaskId,
        quote: purchaseQuote,
        autoRenew: z.boolean().optional(),
      })
      .refine(
        ({ quote, clientRequestId, environmentId, createdByTaskId: taskId }) =>
          quote.intent.clientRequestId === clientRequestId &&
          quote.intent.environmentId === environmentId &&
          quote.intent.createdByTaskId === taskId,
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
  z.strictObject({ payer, clientRequestId: uuid }),
);

/**
 * Pending means poll again, never submit a second purchase. Only a successful
 * operation supplies a row and host. A final failure can still owe credits.
 */
export const sandboxBookingResponseSchema = lazySchema(() => {
  const identity = {
    operationId: identifier,
    payer,
    clientRequestId: uuid,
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
        code: z.literal("reservation_failed"),
        returns: z.tuple([
          termReturn.refine((r) => r.targetMc === r.capturedMc),
        ]),
      }),
      z.strictObject({
        ...failed,
        kind: z.literal("purchase"),
        // Payment drew nothing, or the paid reservation survived a boot failure.
        code: z.enum(["payment_failed", "create_failed"]),
        returns: z.tuple([]),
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
