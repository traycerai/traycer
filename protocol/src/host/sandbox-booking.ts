import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// Send alongside the macOS reader header. Without both, omit progress and
// payment detail and report "starting" as "creating" to the original readers.
export const SANDBOX_BOOKING_PROGRESS_HEADER = "x-traycer-booking-progress";
export const SANDBOX_BOOKING_PROGRESS_HEADER_VALUE = "1";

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
const reuseOffer = lazySchema(() =>
  reuseClaim.extend({ amountMc: z.literal(0) }),
);
export const sandboxTermOfferSchema = lazySchema(() =>
  z.union([purchaseQuote, reuseOffer]),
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
          r.targetMc && r.targetMc <= r.capturedMc,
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

const purchaseStep = lazySchema(() =>
  z.enum(["paying", "reserving", "creating", "starting"]),
);
const reuseStep = lazySchema(() => z.enum(["creating", "starting"]));
// These outcomes precede any draw. Losing stock after capture instead
// requires a reservation_failed answer with the full return due.
const paymentRefusal = lazySchema(() =>
  z.enum(["balance", "spend_limit", "stock", "access"]),
);

// Settled means the capture outcome is known, including a definitive refusal
// or free reuse. It says nothing about how much has been returned.
const progressFields = lazySchema(() =>
  z.strictObject({
    cleanupPending: z.boolean(),
    chargeSettled: z.boolean(),
    retryOffer: reuseOffer.nullable(),
  }),
);

/** Shared account view. The original request key stays on the initiating computer. */
export const sandboxBookingProgressSchema = lazySchema(() => {
  const common = {
    operationId: identifier,
    ...progressFields.shape,
    retryOffer: z.null(),
  };
  const pending = { ...common, status: z.literal("pending") };
  const failed = { ...common, status: z.literal("failed") };
  return z.union([
    z.strictObject({
      ...pending,
      kind: z.literal("purchase"),
      step: purchaseStep,
    }),
    z.strictObject({ ...pending, kind: z.literal("reuse"), step: reuseStep }),
    z.strictObject({
      ...failed,
      kind: z.literal("purchase"),
      code: z.literal("payment_failed"),
      paymentRefusal: paymentRefusal.optional(),
    }),
    z.strictObject({
      ...failed,
      kind: z.literal("purchase"),
      code: z.literal("reservation_failed"),
    }),
    z.strictObject({
      ...failed,
      kind: z.literal("reuse"),
      code: z.literal("booking_taken"),
    }),
    z
      .strictObject({
        ...failed,
        kind: z.enum(["purchase", "reuse"]),
        code: z.literal("create_failed"),
        retryOffer: reuseOffer.nullable(),
      })
      .refine(
        (op) => !op.retryOffer || (op.chargeSettled && !op.cleanupPending),
      ),
  ]);
});
export type SandboxBookingProgress = z.infer<
  typeof sandboxBookingProgressSchema
>;

function matchesBooking(
  offer: z.infer<typeof reuseOffer>,
  booking: { bookingId: string; payer: z.infer<typeof payer> },
) {
  return (
    offer.bookingId === booking.bookingId &&
    offer.payer.kind === booking.payer.kind &&
    offer.payer.id === booking.payer.id
  );
}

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
      operation: sandboxBookingProgressSchema.optional(),
    })
    .refine((b) => {
      const retry = b.operation?.retryOffer;
      if (
        retry &&
        (b.status !== "active" ||
          b.sandboxId !== null ||
          retry.generation !== b.generation ||
          !matchesBooking(retry, b))
      )
        return false;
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
  z.strictObject({ bookings: z.array(sandboxBookingSchema) }),
);
export const sandboxBookingReadSchema = lazySchema(() =>
  z.strictObject({ booking: sandboxBookingSchema }),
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
        // The server verifies the chat against the quoted task and caller.
        agentId: z.string().min(1).max(64).optional(),
        quote: purchaseQuote,
        autoRenew: z.boolean().optional(),
      })
      .refine(
        ({
          quote,
          clientRequestId,
          environmentId,
          createdByTaskId: taskId,
          agentId,
        }) =>
          (agentId === undefined || taskId !== null) &&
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

// Acceptance and recovery echo the private key. Polls on another authorized
// computer use the same outcomes but must reject a key even on failure.
function bookingOperation<Key extends z.ZodRawShape>(key: Key) {
  const identity = {
    ...key,
    operationId: identifier,
    payer,
    bookingId: identifier,
  };
  const kind = z.enum(["purchase", "reuse"]);
  const details = progressFields.partial().shape;
  const pending = {
    ...identity,
    ...details,
    status: z.literal("pending"),
    code: z.literal("booking_pending"),
    retryable: z.literal(true),
  };
  const failed = {
    ...identity,
    ...details,
    status: z.literal("failed"),
    retryable: z.literal(false),
  };
  return z.union([
    z.strictObject({
      ...pending,
      kind: z.literal("purchase"),
      step: purchaseStep,
    }),
    z.strictObject({ ...pending, kind: z.literal("reuse"), step: reuseStep }),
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
      returns: z.tuple([termReturn.refine((r) => r.targetMc === r.capturedMc)]),
    }),
    z.strictObject({
      ...failed,
      kind: z.literal("purchase"),
      code: z.literal("payment_failed"),
      paymentRefusal: paymentRefusal.optional(),
      returns: z.tuple([]),
    }),
    z.strictObject({
      ...failed,
      kind: z.literal("purchase"),
      code: z.literal("create_failed"),
      returns: z.tuple([]),
    }),
    z.strictObject({
      ...failed,
      kind: z.literal("reuse"),
      code: z.literal("create_failed"),
    }),
  ]);
}

// Older servers omit the entire group. A missing offer must never turn an
// incomplete reply into permission to retry.
function validProgress({
  operation: op,
}: {
  operation: Partial<z.infer<typeof progressFields>> & {
    code: string;
    bookingId: string;
    payer: z.infer<typeof payer>;
    paymentRefusal?: z.infer<typeof paymentRefusal>;
  };
}) {
  if (
    op.cleanupPending === undefined &&
    op.chargeSettled === undefined &&
    op.retryOffer === undefined
  )
    return op.paymentRefusal === undefined;
  if (
    op.cleanupPending === undefined ||
    op.chargeSettled === undefined ||
    op.retryOffer === undefined
  )
    return false;
  return (
    op.retryOffer === null ||
    (op.code === "create_failed" &&
      op.chargeSettled &&
      !op.cleanupPending &&
      matchesBooking(op.retryOffer, op))
  );
}

export const sandboxBookingResponseSchema = lazySchema(() =>
  z
    .strictObject({ operation: bookingOperation({ clientRequestId: uuid }) })
    .refine(validProgress),
);
export type SandboxBookingResponse = z.infer<
  typeof sandboxBookingResponseSchema
>;

export const sandboxBookingPollResponseSchema = lazySchema(() =>
  z.strictObject({ operation: bookingOperation({}) }).refine(validProgress),
);
export type SandboxBookingPollResponse = z.infer<
  typeof sandboxBookingPollResponseSchema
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

// Receipt descriptions evolve independently of the accounting identities.
// A new string must never make the whole receipt unreadable.
function description<const K extends string>(values: readonly K[]) {
  return z
    .string()
    .transform(
      (s): K | "unknown" => values.find((value) => value === s) ?? "unknown",
    );
}

export const sandboxMacCostSchema = lazySchema(() =>
  z.union([
    z.strictObject({
      state: z.enum(["covered", "ending"]),
      paidUntilMs: timestamp,
      workCutoffAtMs: timestamp,
    }),
    z.strictObject({ state: z.literal("uncertain") }),
    z.strictObject({
      state: z.literal("kept"),
      diskHourlyMc: z.int().nonnegative(),
      keptUntilMs: timestamp,
    }),
  ]),
);
export type SandboxMacCost = z.infer<typeof sandboxMacCostSchema>;

// Only unfamiliar tags may discard unfamiliar fields. A malformed known
// variant must fail its own decoder instead of falling back to unknown.
function futureKind(...known: string[]) {
  return z
    .string()
    .refine((kind) => !known.includes(kind))
    .transform(() => "unknown" as const);
}

const receiptSource = lazySchema(() => {
  const amountMc = z.int().positive();
  return z
    .strictObject({
      source: description([
        "plan",
        "bonus",
        "purchase",
        "referral",
        "admin_grant",
        "campaign",
      ]),
      capturedMc: amountMc,
      effects: z.array(
        z.union([
          z.strictObject({
            kind: z.enum(["restored", "granted"]),
            amountMc,
            receiptId: identifier,
            paidAtMs: timestamp,
            destination: description(["original", "replacement", "free_plan"]),
            expiry: z.union([
              z.strictObject({ kind: z.literal("at"), atMs: timestamp }),
              z.strictObject({ kind: z.enum(["none", "unknown"]) }),
              z.object({ kind: futureKind("at", "none", "unknown") }),
            ]),
          }),
          z.strictObject({
            kind: z.literal("void"),
            amountMc,
            voidedAtMs: timestamp.nullable(),
            reason: description(["promo_expired_or_revoked", "seat_ended"]),
          }),
          z.strictObject({ kind: z.literal("outstanding"), amountMc }),
          z.object({
            kind: futureKind("restored", "granted", "outstanding", "void"),
            amountMc,
          }),
        ]),
      ),
    })
    .refine(
      (s) => s.effects.reduce((sum, e) => sum + e.amountMc, 0) <= s.capturedMc,
    );
});

const receiptTerm = lazySchema(() => {
  const fields = {
    termId: identifier,
    ordinal: z.int().positive(),
    model: term.shape.model,
    region: term.shape.region,
    termDays: term.shape.termDays,
    wallet: z.union([
      z.strictObject({ kind: z.literal("personal") }),
      z.object({ kind: futureKind("personal", "team", "member") }),
      z.strictObject({
        kind: z.enum(["team", "member"]),
        teamName: z.string().nullable(),
      }),
    ]),
    paidFromMs: timestamp.nullable(),
    paidUntilMs: timestamp.nullable(),
    returnReason: description(["non_delivery", "mac_loss", "other"]).nullable(),
  };
  return z.union([
    z.strictObject({ ...fields, state: z.enum(["pending", "unavailable"]) }),
    z.strictObject({
      ...fields,
      state: z.literal("refused"),
      reason: description([
        "balance",
        "spend_limit",
        "stock",
        "access",
      ]).nullable(),
    }),
    z
      .strictObject({
        ...fields,
        state: z.literal("captured"),
        capturedAtMs: timestamp,
        capturedMc: z.int().positive(),
        returns: z
          .strictObject({
            targetMc: z.int().positive(),
            restoredMc: z.int().nonnegative(),
            grantedMc: z.int().nonnegative(),
            voidedMc: z.int().nonnegative(),
            outstandingMc: z.int().nonnegative(),
            pending: z.boolean(),
          })
          .nullable(),
        sources: z.array(receiptSource).nullable(),
      })
      .refine(({ capturedMc, returns: r, sources }) => {
        if (
          r &&
          (r.targetMc > capturedMc ||
            r.restoredMc + r.grantedMc + r.voidedMc + r.outstandingMc !==
              r.targetMc)
        )
          return false;
        if (sources === null) return true;
        const amounts = {
          restored: 0,
          granted: 0,
          void: 0,
          outstanding: 0,
          unknown: 0,
        };
        let drawn = 0;
        for (const source of sources) {
          drawn += source.capturedMc;
          for (const effect of source.effects)
            amounts[effect.kind] += effect.amountMc;
        }
        // The known amounts cannot exceed their categories. Requiring all
        // effects to exhaust the target also forces equality when none are unknown.
        return (
          drawn === capturedMc &&
          amounts.restored +
            amounts.granted +
            amounts.void +
            amounts.outstanding +
            amounts.unknown ===
            (r?.targetMc ?? 0) &&
          amounts.restored <= (r?.restoredMc ?? 0) &&
          amounts.granted <= (r?.grantedMc ?? 0) &&
          amounts.void <= (r?.voidedMc ?? 0) &&
          amounts.outstanding <= (r?.outstandingMc ?? 0)
        );
      }),
  ]);
});

// A failed booking can have a settled charge. A refused term never does.
export const sandboxBookingReceiptSchema = lazySchema(() =>
  z.strictObject({
    bookingId: identifier,
    coverage: z.enum(["complete", "partial", "unavailable"]),
    sandboxLabel: z.string().nullable(),
    status: z.enum(["pending", "active", "ending", "ended", "failed"]),
    terms: z.array(receiptTerm),
  }),
);
export type SandboxBookingReceipt = z.infer<typeof sandboxBookingReceiptSchema>;
