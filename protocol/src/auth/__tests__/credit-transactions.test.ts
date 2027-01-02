import { describe, expect, it } from "vitest";
import {
  creditTransactionsPageSchema,
  type CreditTransaction,
} from "@traycer/protocol/auth/credit-transactions";

const ROW: CreditTransaction = {
  id: "log-1",
  createdAt: "2027-01-01T12:00:00.000Z",
  name: "Sandbox compute",
  userQuery: null,
  status: "SUCCESS",
  amount: 0.055,
  sources: [{ kind: "plan", label: "Plan", amount: 0.055 }],
};

const PAGINATION = { nextCursor: "next" };

describe("creditTransactionsPageSchema", () => {
  it("strips keys it does not know", () => {
    const parsed = creditTransactionsPageSchema.parse({
      addedByANewerServer: true,
      logs: [
        {
          ...ROW,
          addedByANewerServer: true,
          sources: [{ ...ROW.sources[0], addedByANewerServer: true }],
        },
      ],
      pagination: { ...PAGINATION, addedByANewerServer: true },
    });

    expect(parsed).toStrictEqual({ logs: [ROW], pagination: PAGINATION });
  });

  it("reads a status it does not know", () => {
    const parsed = creditTransactionsPageSchema.parse({
      logs: [{ ...ROW, status: "ON_HOLD" }],
      pagination: PAGINATION,
    });

    expect(parsed.logs[0]?.status).toBe("ON_HOLD");
  });

  it("refuses a row without sources", () => {
    const { sources: _sources, ...withoutSources } = ROW;

    const parsed = creditTransactionsPageSchema.safeParse({
      logs: [withoutSources],
      pagination: PAGINATION,
    });

    expect(parsed.success).toBe(false);
  });

  it("refuses a source without its kind", () => {
    const parsed = creditTransactionsPageSchema.safeParse({
      logs: [{ ...ROW, sources: [{ label: "Plan", amount: 0.055 }] }],
      pagination: PAGINATION,
    });

    expect(parsed.success).toBe(false);
  });
});
