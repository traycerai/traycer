import { useEffect, type ReactNode } from "react";
import {
  loadFirstRun,
  loadWhatsNewPage,
} from "@/components/whats-new/load-whats-new-page";
import { useWhatsNewClaim } from "@/hooks/whats-new/use-whats-new-claim";
import { useHoldLaunchCover } from "@/lib/launch/launch-cover";
import { useOnboardingDue } from "@/stores/onboarding/onboarding-store";

/**
 * The blank moment in which the window finds out whether this person has seen
 * the tour, so neither the app nor the tour flashes before the other.
 */
export function WhatsNewWait(): ReactNode {
  useWhatsNewClaim();
  useHoldLaunchCover("page");
  const setsUp = useOnboardingDue();
  // Ahead of the tour's first frame. A failure is met there.
  useEffect(() => {
    const page = setsUp ? loadFirstRun() : loadWhatsNewPage();
    page.catch(() => undefined);
  }, [setsUp]);
  return <div className="h-full bg-background" aria-busy />;
}
