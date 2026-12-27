import { useEffect, type ReactNode } from "react";
import { loadWhatsNewPage } from "@/components/whats-new/load-whats-new-page";
import { useWhatsNewClaim } from "@/hooks/whats-new/use-whats-new-claim";
import { useHoldLaunchCover } from "@/lib/launch/launch-cover";

/**
 * The blank moment in which the window finds out whether this person has seen
 * the tour, so neither the app nor the tour flashes before the other.
 */
export function WhatsNewWait(): ReactNode {
  useWhatsNewClaim();
  useHoldLaunchCover("page");
  // Ahead of the tour's first frame. A failure is met there.
  useEffect(() => {
    loadWhatsNewPage().catch(() => undefined);
  }, []);
  return <div className="h-full bg-background" aria-busy />;
}
