import { useEffect } from "react";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import type { WhatsNewClaim } from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import type { WhatsNewOpening } from "@/components/whats-new/building/scene";
import {
  WHATS_NEW_ANNOUNCEMENT,
  useWhatsNewOwed,
} from "@/hooks/whats-new/use-whats-new-launch";
import type { AuthService } from "@/lib/auth/auth-service";
import { useAuthService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  useOnboardingStore,
  wasSetUpByVersion1,
} from "@/stores/onboarding/onboarding-store";
import {
  leaveWhatsNew,
  recordWhatsNewOpening,
} from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";

/** How long the app may be held back for the answer. */
export const ANSWER_WAIT_MS = 3_000;
/** Offline there is nobody to ask; a sign-in still being checked gets this. */
const UNVERIFIED_WAIT_MS = 800;

/**
 * Version 1 is shown only to somebody who used it: a computer of their account
 * ran it, or this device was set up by it.
 */
export function openingFor(claim: WhatsNewClaim): WhatsNewOpening {
  return claim.earlierUse === "computer" ? "from-v1" : openingOnThisDevice();
}

/** What this device knows of it by itself, as long as nobody has answered. */
export function openingOnThisDevice(): WhatsNewOpening {
  return wasSetUpByVersion1(useOnboardingStore.getState()) ? "from-v1" : "new";
}

function claimOptions(auth: AuthService, userId: string | null) {
  return queryOptions({
    queryKey: authQueryKeys.whatsNewClaim(userId),
    queryFn:
      userId === null ? skipToken : () => auth.claimWhatsNew("2.0", userId),
    retry: false,
    staleTime: Infinity,
  });
}

/** Opens the tour, or leaves the window to the app. */
async function settle(userId: string, claim: WhatsNewClaim): Promise<void> {
  const announcements = useFeatureAnnouncementsStore.getState();
  const { completedAt } = useOnboardingStore.getState();
  recordWhatsNewOpening(userId, openingFor(claim));
  if (!claim.show) {
    announcements.consume(WHATS_NEW_ANNOUNCEMENT);
    useWhatsNewStore.getState().close();
    return;
  }
  // Two windows of one install get the same yes, and one of them shows it.
  if (!useWhatsNewStore.getState().beginClaim(userId)) return;
  // With the setup in it, the tour counts as seen once that is done.
  const won =
    completedAt === null || (await announcements.claim(WHATS_NEW_ANNOUNCEMENT));
  const tour = useWhatsNewStore.getState();
  // Another account took the window in the meantime.
  if (tour.userId !== userId) return;
  if (!won) {
    tour.close();
    return;
  }
  // From here the start page has the way back, should the app quit mid-tour.
  leaveWhatsNew(userId);
  tour.openAtLaunch(userId);
}

/**
 * Asks whether this device shows the tour, and opens it or closes the
 * question. No answer in time closes it for this launch: the next one asks
 * again, and the servers give this sign-in the same answer.
 */
export function useWhatsNewClaim(): void {
  const auth = useAuthService();
  const userId = useAuthStore(signedInUserId);
  const owed = useWhatsNewOwed() === "owed";
  const { data, isError } = useQuery(claimOptions(auth, owed ? userId : null));
  const claim = data?.kind === "ok" ? data.response : null;
  const unanswerable = isError || (data !== undefined && claim === null);

  useEffect(() => {
    if (unanswerable) useWhatsNewStore.getState().close();
  }, [unanswerable]);

  useEffect(() => {
    if (userId === null || claim === null) return;
    settle(userId, claim).catch(() => useWhatsNewStore.getState().close());
  }, [claim, userId]);

  // Starts over once the answer is in, for the claim against other windows.
  const answered = claim !== null;
  const wait = userId === null ? UNVERIFIED_WAIT_MS : ANSWER_WAIT_MS;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const { phase, close } = useWhatsNewStore.getState();
      if (phase === "undecided" || phase === "claiming") close();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [answered, wait]);
}
