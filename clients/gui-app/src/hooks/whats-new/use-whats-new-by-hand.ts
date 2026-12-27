import { useEffect, useState } from "react";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import {
  ANSWER_WAIT_MS,
  openingFor,
} from "@/hooks/whats-new/use-whats-new-claim";
import { WHATS_NEW_ANNOUNCEMENT } from "@/hooks/whats-new/use-whats-new-launch";
import type { AuthService } from "@/lib/auth/auth-service";
import { useAuthService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import {
  recordWhatsNewOpening,
  useWhatsNewProgressStore,
} from "@/stores/onboarding/whats-new-progress-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";

const ASK_AGAIN_MS = 60_000;

function toldOptions(auth: AuthService, userId: string | null) {
  return queryOptions({
    queryKey: authQueryKeys.whatsNewOpenedByHand(userId),
    queryFn:
      userId === null
        ? skipToken
        : async () => {
            const result = await auth.claimWhatsNew("2.0", userId);
            if (result.kind === "ok") return result.response;
            throw new Error(`What's new was not recorded: ${result.kind}`);
          },
    retry: false,
    staleTime: Infinity,
    refetchInterval: (query) =>
      query.state.data === undefined ? ASK_AGAIN_MS : false,
  });
}

/**
 * Tells the servers about a tour the person opened themselves, so that it
 * does not come by itself on their other devices. Asks until they answer, at
 * later launches too: progress without an opening is a tour they have not
 * heard of. Answers whether the first request is still out.
 */
export function useWhatsNewTold(): boolean {
  const auth = useAuthService();
  const userId = useAuthStore(signedInUserId);
  const untold = useWhatsNewProgressStore(
    ({ progress }) =>
      userId !== null &&
      progress.userId === userId &&
      progress.opening === null,
  );
  const { data, failureCount, isError } = useQuery(
    toldOptions(auth, untold ? userId : null),
  );
  useEffect(() => {
    if (!untold || userId === null || data === undefined) return;
    const { completedAt } = useOnboardingStore.getState();
    recordWhatsNewOpening(userId, openingFor(data, completedAt));
  }, [data, untold, userId]);
  return untold && !isError && failureCount === 0;
}

/**
 * A tour the person opens counts as the one time it comes by itself. Answers
 * whether it can be drawn: which opening fits is known, or did not come in
 * time. Once drawn it stays.
 */
export function useWhatsNewByHand(awaited: boolean): boolean {
  const [drawn, setDrawn] = useState(!awaited);
  if (!awaited && !drawn) setDrawn(true);
  useEffect(() => {
    useFeatureAnnouncementsStore.getState().consume(WHATS_NEW_ANNOUNCEMENT);
    const timer = window.setTimeout(() => setDrawn(true), ANSWER_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return drawn;
}
