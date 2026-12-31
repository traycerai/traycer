import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useAuthService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { useSampledNow } from "@/lib/relative-time";

/** The server's clock and this one can differ by a little. */
const AFTER_CHANGE_MS = 5_000;

/**
 * While mounted, refreshes the signed-in user's credits once, just after
 * `changesAt`: when some of the credit on screen ends or starts again.
 */
export function useRefreshCreditsAtChange(changesAt: number | null): void {
  const queryClient = useQueryClient();
  const auth = useAuthService();
  const now = useSampledNow();
  const refreshedFor = useRef<number | null>(null);
  useEffect(() => {
    if (
      changesAt === null ||
      now < changesAt + AFTER_CHANGE_MS ||
      refreshedFor.current === changesAt
    ) {
      return;
    }
    refreshedFor.current = changesAt;
    void queryClient.invalidateQueries({ queryKey: authQueryKeys.user(auth) });
  }, [auth, changesAt, now, queryClient]);
}
