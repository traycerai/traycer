import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The plan, next bill and payment state of a person or a team, as authn-v3
 * works them out (`GET api/v3/billing/plan?account=personal|<team id>`), and
 * the Stripe page that holds the invoices or the saved card
 * (`POST api/v3/billing/portal`).
 *
 * Every amount is final: seats and discount are already in it. A client
 * formats what it gets and works out no total, date or permission.
 *
 * Lenient for the same reason as `credit-offers.ts`: unknown keys are
 * stripped. A next bill this client cannot read is `unknown`, never absent,
 * because absent says that nothing is due.
 */

/** Whole cents, never a fraction. */
export type BillingMoney = { cents: number; currency: string };

export type BillingInterval = "day" | "week" | "month" | "year";

export type BillingDiscount =
  | { kind: "percent"; percentOff: number }
  | { kind: "amount"; amountOff: BillingMoney };

export type CurrentBillingPlan = {
  kind: "current";
  name: string;
  /** `payment-failed` wins over `ending`, and `ending` over `trial`. */
  state: "active" | "trial" | "payment-failed" | "ending";
  /** What one period costs now; null when Stripe names no fixed price. */
  total: BillingMoney | null;
  interval: BillingInterval | null;
  discount: BillingDiscount | null;
  /** ISO 8601, UTC. */
  trialEndsAt: string | null;
  /** ISO 8601, UTC. */
  endsAt: string | null;
  /**
   * Whether another plan can be picked from this one. Says nothing of
   * cancelling, resuming, the seat count or fixing a payment: a plan that
   * cannot be changed can still allow them.
   */
  changeable: boolean;
};

/**
 * `none`: never had a plan, or it ended. `hidden`: Stripe has a live plan that
 * is not shown here, so nothing may be offered for sale.
 */
export type BillingPlan =
  | { kind: "none" }
  | { kind: "hidden" }
  | CurrentBillingPlan;

export type NextBill = {
  /** `change` when a planned change of the plan takes effect with this bill. */
  kind: "bill" | "change";
  /** ISO 8601, UTC. */
  at: string;
  amountDue: BillingMoney;
  /** Null when the bill renews no single plan. */
  planName: string | null;
  interval: BillingInterval | null;
  /** Null for a person. */
  seats: number | null;
  discount: BillingDiscount | null;
  /** The part of the account credit this bill uses. */
  accountCredit: BillingMoney | null;
};

export type BillingSeats = {
  members: number;
  empty: number;
  /** Null when no plan is shown. */
  billed: number | null;
};

export type BillingPlanResponse = {
  /** `owner` is the person's own account. */
  role: "owner" | "admin" | "member";
  plan: BillingPlan;
  /** Null for a person. */
  seats: BillingSeats | null;
  /** `unknown` when Stripe did not answer; null when nothing is due. */
  next: NextBill | { kind: "unknown" } | null;
  /** The credit Stripe takes off the next bills; null when there is none. */
  accountCredit: BillingMoney | null;
  /** Absent for a member, and when Stripe did not answer. */
  card?: { onFile: boolean };
  trialAvailable: boolean;
};

/** `account` is `personal` or a team id. */
export type BillingPortalRequest = {
  account: string;
  page: "invoices" | "payment";
};

export type BillingPortalResponse = { url: string };

const billingMoneySchema = lazySchema(() =>
  z.object({ cents: z.number().int(), currency: z.string().min(1) }),
);

const billingIntervalSchema = lazySchema(() =>
  z.enum(["day", "week", "month", "year"]),
);

const billingDiscountSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("percent"), percentOff: z.number() }),
    z.object({ kind: z.literal("amount"), amountOff: billingMoneySchema }),
  ]),
);

const billingPlanSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.literal("hidden") }),
    z.object({
      kind: z.literal("current"),
      name: z.string(),
      state: z.enum(["active", "trial", "payment-failed", "ending"]),
      total: billingMoneySchema.nullable(),
      interval: billingIntervalSchema.nullable(),
      discount: billingDiscountSchema.nullable(),
      trialEndsAt: z.iso.datetime().nullable(),
      endsAt: z.iso.datetime().nullable(),
      changeable: z.boolean(),
    }),
  ]),
);

const nextBillSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("unknown") }),
    z.object({
      kind: z.enum(["bill", "change"]),
      at: z.iso.datetime(),
      amountDue: billingMoneySchema,
      planName: z.string().nullable(),
      interval: billingIntervalSchema.nullable(),
      seats: z.number().int().nullable(),
      discount: billingDiscountSchema.nullable(),
      accountCredit: billingMoneySchema.nullable(),
    }),
  ]),
);

export const billingPlanResponseSchema: z.ZodType<BillingPlanResponse> =
  lazySchema(() =>
    z.object({
      role: z.enum(["owner", "admin", "member"]),
      plan: billingPlanSchema,
      seats: z
        .object({
          members: z.number().int(),
          empty: z.number().int(),
          billed: z.number().int().nullable(),
        })
        .nullable(),
      next: nextBillSchema.nullable().catch({ kind: "unknown" }),
      accountCredit: billingMoneySchema.nullable(),
      card: z.object({ onFile: z.boolean() }).optional(),
      trialAvailable: z.boolean(),
    }),
  );

export const billingPortalRequestSchema: z.ZodType<BillingPortalRequest> =
  lazySchema(() =>
    z.object({ account: z.string(), page: z.enum(["invoices", "payment"]) }),
  );

export const billingPortalResponseSchema: z.ZodType<BillingPortalResponse> =
  lazySchema(() => z.object({ url: z.url() }));
