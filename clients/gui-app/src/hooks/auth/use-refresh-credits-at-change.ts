import { useQueryClient } from "@tanstack/react-query";
import {
  nextChangeRead,
  type ChangeReads,
} from "@traycer/protocol/auth/credit-left";
import { useEffect, useRef } from "react";
import { useAuthService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { useSampledNow } from "@/lib/relative-time";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * While mounted, refreshes the signed-in user's credits just after some of the
 * credit on screen ends or starts again. `changedAt` answers when that last
 * happened by a given time.
 */
export function useRefreshCreditsAtChange(
  changedAt: (now: number) => number | null,
): void {
  const queryClient = useQueryClient();
  const auth = useAuthService();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const now = useSampledNow();
  const reads = useRef<ChangeReads | null>(null);
  const lastChange = changedAt(now);
  useEffect(() => {
    const next = nextChangeRead(reads.current, userId, lastChange, now);
    if (next === null) return;
    reads.current = next;
    void queryClient.invalidateQueries({ queryKey: authQueryKeys.user(auth) });
  }, [auth, lastChange, now, queryClient, userId]);
}
