import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { Referrals } from "@traycer/protocol/auth/referrals";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useAuthService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/** The signed-in person's invite link and who joined with it. */
export function useAuthReadReferrals(): UseQueryResult<Referrals> {
  const auth = useAuthService();
  const userId = useAuthStore(signedInUserId);
  return useQuery(
    queryOptions<Referrals>({
      queryKey: authQueryKeys.referrals(auth, userId),
      meta: signInReadMeta(userId, null),
      enabled: userId !== null,
      // Nobody's answer stays behind, and the next opening asks again.
      gcTime: 0,
      queryFn: async ({ signal }) => {
        const result = await auth.readReferrals(signal);
        if (result.kind !== "ok") {
          throw new Error(`Referrals unavailable (${result.kind}).`);
        }
        return result.referrals;
      },
    }),
  );
}
