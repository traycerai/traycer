import { useEffect, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";

/** How long a pending chunk load stays invisible before its screen paints. */
export const ROUTE_PENDING_MS = 200;

/**
 * Generic full-pane loading screen the router shows as its
 * `defaultPendingComponent` while a route's code-split chunk is still being
 * fetched. Without it, the router keeps the previous page visible until
 * the target route's component is ready.
 *
 * Keep this eager so it can paint while route chunks load. Importing
 * EpicShell would pull the canvas into startup. Copying its layout
 * would require keeping two versions in sync.
 */
export function RoutePendingScreen() {
  return (
    <div
      data-testid="route-pending-screen"
      className="flex min-h-0 flex-1 items-center justify-center bg-background"
    >
      <AgentSpinningDots
        className={undefined}
        testId="route-pending-spinner"
        variant="dots2"
        tone="muted"
      />
    </div>
  );
}

/** Match the router delay to avoid flashing a spinner on fast loads. */
export function DelayedRoutePendingScreen(): ReactNode {
  return (
    <DelayedPending>
      <RoutePendingScreen />
    </DelayedPending>
  );
}

/** The same for a tile, whose place is not a flex box. */
export function DelayedTilePendingScreen(): ReactNode {
  return (
    <div className="flex h-full min-h-0 w-full">
      <DelayedRoutePendingScreen />
    </div>
  );
}

/** Mount only while a wait is visible. Finishing it never waits for the timer. */
export function DelayedPending({ children }: { readonly children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), ROUTE_PENDING_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? children : null;
}
