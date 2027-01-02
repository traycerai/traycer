import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type {
  CreditTransaction,
  CreditTransactionsPage,
} from "@traycer/protocol/auth/credit-transactions";
import type { CreditTransactionsRequest } from "@traycer-clients/shared/auth/credit-transactions";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useAuthService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/**
 * The signed-in person's credit transactions of a period, newest first. It
 * reads from the account's servers alone, so it needs no computer. It reads
 * whenever it is mounted, so a caller mounts it only while its list is shown.
 */
export function useAuthListCreditTransactions(
  period: Pick<CreditTransactionsRequest, "from" | "to">,
): UseInfiniteQueryResult<readonly CreditTransaction[]> {
  const auth = useAuthService();
  const userId = useAuthStore(signedInUserId);
  return useInfiniteQuery(
    infiniteQueryOptions<
      CreditTransactionsPage,
      Error,
      readonly CreditTransaction[],
      readonly unknown[],
      string | null
    >({
      queryKey: authQueryKeys.creditTransactions({ auth, userId, ...period }),
      meta: signInReadMeta(userId, null),
      enabled: userId !== null,
      // Nobody's list stays behind, and the next opening asks again.
      gcTime: 0,
      initialPageParam: null,
      queryFn: async ({ pageParam, signal }) => {
        const result = await auth.listCreditTransactions(
          { ...period, cursor: pageParam },
          signal,
        );
        if (result.kind !== "ok") {
          throw new Error(`Credit transactions unavailable (${result.kind}).`);
        }
        return result.page;
      },
      getNextPageParam: (page) => page.pagination.nextCursor,
      select: ({ pages }) => pages.flatMap((page) => page.logs),
    }),
  );
}
