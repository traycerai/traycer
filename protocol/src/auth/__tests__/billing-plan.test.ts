import { describe, expect, it } from "vitest";
import {
  billingPlanResponseSchema,
  billingPortalRequestSchema,
  type BillingPlanResponse,
} from "@traycer/protocol/auth/billing-plan";

const PLAN: BillingPlanResponse["plan"] = {
  kind: "current",
  name: "Sync",
  state: "active",
  total: { cents: 2400, currency: "usd" },
  interval: "month",
  discount: { kind: "percent", percentOff: 20 },
  trialEndsAt: null,
  endsAt: null,
  changeable: true,
};

const NEXT: BillingPlanResponse["next"] = {
  kind: "bill",
  at: "2027-02-01T00:00:00.000Z",
  amountDue: { cents: 1900, currency: "usd" },
  planName: "Sync",
  interval: "month",
  seats: 3,
  discount: null,
  accountCredit: { cents: 500, currency: "usd" },
};

const SEATS = { members: 3, empty: 2, billed: 3 };

function answer(overrides: Partial<BillingPlanResponse>): BillingPlanResponse {
  return {
    role: "admin",
    plan: PLAN,
    seats: SEATS,
    next: NEXT,
    accountCredit: null,
    card: { onFile: true },
    trialAvailable: false,
    ...overrides,
  };
}

describe("billingPlanResponseSchema", () => {
  it("strips keys it does not know", () => {
    const parsed = billingPlanResponseSchema.parse({
      ...answer({}),
      addedByANewerServer: true,
      plan: { ...PLAN, addedByANewerServer: true },
      next: { ...NEXT, addedByANewerServer: true },
      seats: { ...SEATS, addedByANewerServer: true },
    });

    expect(parsed).toStrictEqual(answer({}));
  });

  it.each([
    ["of an unknown kind", { next: { ...NEXT, kind: "estimate" } }],
    ["that is missing", { next: undefined }],
  ])("reads a next bill %s as unknown", (_name, overrides) => {
    const parsed = billingPlanResponseSchema.parse({
      ...answer({}),
      ...overrides,
    });

    expect(parsed.next).toStrictEqual({ kind: "unknown" });
  });

  it("keeps a null next bill", () => {
    expect(
      billingPlanResponseSchema.parse(answer({ next: null })).next,
    ).toBeNull();
  });

  it("reads an answer without a card and adds none", () => {
    const { card: _card, ...withoutCard } = answer({});

    expect(billingPlanResponseSchema.parse(withoutCard)).toStrictEqual(
      withoutCard,
    );
  });

  it("refuses a fraction of a cent", () => {
    const parsed = billingPlanResponseSchema.safeParse(
      answer({ accountCredit: { cents: 1.5, currency: "usd" } }),
    );

    expect(parsed.success).toBe(false);
  });

  it("refuses an unknown plan kind", () => {
    const parsed = billingPlanResponseSchema.safeParse({
      ...answer({}),
      plan: { kind: "lifetime" },
    });

    expect(parsed.success).toBe(false);
  });
});

describe("billingPortalRequestSchema", () => {
  it("refuses an unknown page", () => {
    expect(
      billingPortalRequestSchema.safeParse({
        account: "personal",
        page: "plans",
      }).success,
    ).toBe(false);
  });
});
