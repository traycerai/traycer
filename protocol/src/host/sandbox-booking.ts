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
export const sandboxTermOfferSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("purchase"),
    payer,
    ...term.shape,
    prepaid: z.literal(true),
    expiresAt: timestamp,
  }),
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
    })
    .refine(
      (r) =>
        r.restoredMc + r.newCreditsMc <= r.targetMc &&
        r.targetMc <= r.capturedMc,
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
      returns: z.array(termReturn).readonly(),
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
    })
    .refine(
      (b) => new Set(b.returns.map((r) => r.termId)).size === b.returns.length,
    ),
);
export type SandboxBooking = z.infer<typeof sandboxBookingSchema>;

/**
 * Replay the unchanged request under (quote.payer, clientRequestId). Expiry
 * applies at first acceptance. A reuse is free, names the generation being
 * claimed and never changes renewal. Reject any extra price or preference,
 * even zero or false, instead of silently stripping it.
 */
export const sandboxBookingRequestSchema = lazySchema(() => {
  const fields = {
    os: z.literal("macos"),
    clientRequestId: identifier,
    displayName: z.string().min(1).max(191),
    environmentId: identifier.nullable(),
  };
  return z.union([
    z.strictObject({
      ...fields,
      quote: sandboxTermOfferSchema,
      autoRenew: z.boolean().optional(),
    }),
    z.strictObject({
      ...fields,
      quote: z.strictObject({
        kind: z.literal("reuse"),
        payer,
        bookingId: identifier,
        generation: z.int().nonnegative(),
      }),
    }),
  ]);
});
export type SandboxBookingRequest = z.infer<typeof sandboxBookingRequestSchema>;

/**
 * Acknowledgement before placement. Poll by the same payer and clientRequestId
 * even if the first reply was lost. Neither a sandbox nor a host exists yet.
 * A lost reuse claim cannot progress to payment or reservation.
 */
export const sandboxBookingResponseSchema = lazySchema(() =>
  z.strictObject({
    operation: z
      .strictObject({
        status: z.literal("pending"),
        payer,
        clientRequestId: identifier,
        bookingId: identifier,
        kind: z.enum(["purchase", "reuse"]),
        step: z.enum(["paying", "reserving", "creating"]),
      })
      .refine((op) => op.kind === "purchase" || op.step === "creating"),
  }),
);
export type SandboxBookingResponse = z.infer<
  typeof sandboxBookingResponseSchema
>;
