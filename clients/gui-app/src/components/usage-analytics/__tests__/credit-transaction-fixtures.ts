import type { CreditTransaction } from "@traycer/protocol/auth/credit-transactions";
import type { ListCreditTransactionsFetchResult } from "@traycer-clients/shared/auth/credit-transactions";

/** A charged transaction paid by the plan, with what a case changes. */
export function creditTransaction(
  overrides: Partial<CreditTransaction>,
): CreditTransaction {
  return {
    id: "log-1",
    createdAt: "2027-01-01T12:00:00.000Z",
    name: "Sandbox compute",
    userQuery: null,
    status: "SUCCESS",
    amount: 0.055,
    sources: [{ kind: "plan", label: "Plan", amount: 0.055 }],
    ...overrides,
  };
}

export function transactionsAnswer(
  logs: readonly CreditTransaction[],
  nextCursor: string | null,
): ListCreditTransactionsFetchResult {
  return {
    kind: "ok",
    page: { logs: [...logs], pagination: { nextCursor } },
  };
}
