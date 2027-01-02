import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ReadBillingPlanFetchResult } from "@traycer-clients/shared/auth/billing-plan";
import { useOnceOnReturn } from "@/hooks/use-once-on-return";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useAuthService } from "@/lib/host";
import { rereadMountedQueries } from "@/lib/host/reread-mounted-queries";
import { authQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/** Whose plan to read, and the reader's role there as the app knows it. */
export interface BillingPlanAccount {
  /** `personal`, or a team's id. */
  readonly id: string;
  readonly role: string;
}

/** An answer that stands; every other result is the read's error. */
export type BillingPlanAnswer = Extract<
  ReadBillingPlanFetchResult,
  { readonly kind: "ok" | "unsupported" | "no-access" }
>;

function billingPlanQueryOptions(
  auth: AuthService,
  userId: string | null,
  account: BillingPlanAccount | null,
) {
  if (userId === null || account === null) {
    return queryOptions<BillingPlanAnswer>({
      queryKey: authQueryKeys.billingPlanMissing(),
      queryFn: () => Promise.resolve({ kind: "unsupported" }),
      enabled: false,
    });
  }
  return queryOptions<BillingPlanAnswer>({
    queryKey: authQueryKeys.billingPlan({
      auth,
      userId,
      account: account.id,
      role: account.role,
    }),
    meta: signInReadMeta(userId, null),
    queryFn: async ({ signal }) => {
      const result = await auth.readBillingPlan(account.id, signal);
      if (result.kind === "unauthorized" || result.kind === "network-error") {
        throw new Error(`Billing plan unavailable (${result.kind}).`);
      }
      return result;
    },
    // Nobody's answer stays behind once the page is on another account or role.
    gcTime: 0,
  });
}

/** The plan Settings ▸ Billing shows, read again when the person comes back. */
export function useAuthReadBillingPlan(
  account: BillingPlanAccount | null,
): UseQueryResult<BillingPlanAnswer> {
  const auth = useAuthService();
  const userId = useAuthStore(signedInUserId);
  const queryClient = useQueryClient();
  const options = billingPlanQueryOptions(auth, userId, account);
  const plan = useQuery(options);
  // Not joined to a read under way, which can be older than what they changed.
  useOnceOnReturn(
    userId !== null && account !== null,
    () => void rereadMountedQueries(queryClient, options.queryKey),
  );
  return plan;
}
