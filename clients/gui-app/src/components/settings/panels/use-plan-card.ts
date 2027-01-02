import type { UseQueryResult } from "@tanstack/react-query";
import type { BillingPlanResponse } from "@traycer/protocol/auth/billing-plan";
import type { BillingAccount } from "@/components/settings/panels/use-billing-credits";
import {
  useAuthReadBillingPlan,
  type BillingPlanAnswer,
} from "@/hooks/auth/use-billing-plan-query";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

export type PlanView =
  | { readonly kind: "loading" | "failed" | "no-access" }
  | { readonly kind: "ready"; readonly answer: BillingPlanResponse };

export interface BillingPlanCard {
  /** Null without an account, or on a server without the read. */
  readonly card: {
    /** Person, account and role: a press under way ends with any of them. */
    readonly key: string;
    readonly account: BillingAccount;
    readonly view: PlanView;
  } | null;
  readonly isFetching: boolean;
  readonly reread: () => Promise<void>;
}

/** The Plan card of the account the page is on. */
export function usePlanCard(account: BillingAccount | null): BillingPlanCard {
  const userId = useAuthStore(signedInUserId);
  const plan = useAuthReadBillingPlan(account);
  const view = planView(plan);
  return {
    card:
      account === null || view === null
        ? null
        : {
            key: [userId, account.id, account.role].join(":"),
            account,
            view,
          },
    isFetching: plan.isFetching,
    reread: async () => {
      if (account !== null) await plan.refetch();
    },
  };
}

/** An answer shows only while it is the last one: a failed read takes it away. */
function planView({
  data,
  isError,
  isFetching,
}: UseQueryResult<BillingPlanAnswer>): PlanView | null {
  if (isFetching && (isError || data === undefined)) return { kind: "loading" };
  if (isError) return { kind: "failed" };
  switch (data?.kind) {
    case "ok":
      return { kind: "ready", answer: data.plan };
    case "no-access":
      return { kind: "no-access" };
    case "unsupported":
    case undefined:
      return null;
  }
}
