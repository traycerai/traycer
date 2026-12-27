import { useEffect } from "react";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingOutcome } from "@/stores/onboarding/onboarding-store";
import { leaveWhatsNew } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  isFeatureAnnouncementConsumed,
  useFeatureAnnouncementsServed,
  useFeatureAnnouncementsStore,
} from "@/stores/settings/feature-announcements-store";

export const WHATS_NEW_ANNOUNCEMENT = "whats-new-2.0";

/**
 * Whether this install still owes the tour: never twice, and with the setup
 * still ahead only to somebody signed in, who does it in the tour. `unknown`
 * until both records are served.
 */
export function useWhatsNewOwed(): "unknown" | "owed" | "not-owed" {
  const setup = useOnboardingOutcome();
  const signedIn = useAuthStore(({ status }) => status === "signed-in");
  const served = useFeatureAnnouncementsServed();
  const seen = useFeatureAnnouncementsStore((state) =>
    isFeatureAnnouncementConsumed(state.consumed, WHATS_NEW_ANNOUNCEMENT),
  );
  if (setup === "unknown" || !served) return "unknown";
  return !seen && (setup === "finished" || signedIn) ? "owed" : "not-owed";
}

/**
 * What the What's new tour asks of a window that is starting: nothing, a
 * moment to find out whether this person has seen it (`wait`), or the window
 * itself (`tour`).
 */
export type WhatsNewLaunch = "none" | "wait" | "tour";

export function useWhatsNewLaunch(input: {
  readonly admitted: boolean;
  /** The window opens on Settings, which come first. */
  readonly busy: boolean;
}): WhatsNewLaunch {
  const phase = useWhatsNewStore((state) => state.phase);
  const userId = useWhatsNewStore((state) => state.userId);
  const accountId = useAuthStore(accountUserId);
  const owed = useWhatsNewOwed();
  if (!input.admitted || input.busy) return "none";
  switch (phase) {
    case "launch":
      // Never one frame of it to the next account.
      return userId === accountId ? "tour" : "wait";
    // Winning the claim marks the tour as seen before this window opens it.
    case "claiming":
      return "wait";
    case "undecided":
      return owed === "not-owed" ? "none" : "wait";
    case "over-app":
    case "closed":
      return "none";
  }
}

/**
 * Once the app is on screen, the tour no longer comes by itself. A tour the
 * person was taken out of, by a link that opened Settings, counts as left.
 * One that was open when the account changed goes with its account.
 */
export function useWhatsNewEndsWithApp(appShown: boolean): void {
  const accountId = useAuthStore(accountUserId);
  useEffect(() => {
    useWhatsNewStore.getState().keepFor(accountId);
  }, [accountId]);
  useEffect(() => {
    const { phase, close } = useWhatsNewStore.getState();
    if (!appShown) {
      // Signed out with the tour over the app: it does not come back with it.
      if (phase === "over-app") close();
      return;
    }
    if (phase === "launch") {
      leaveWhatsNew(accountUserId(useAuthStore.getState()));
    }
    if (phase !== "over-app" && phase !== "closed") close();
  }, [appShown]);
}
