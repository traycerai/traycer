import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { DelayedPending } from "@/components/loading/route-pending-screen";

/**
 * Says that a window the person asked for is on its way. It takes no press and
 * no focus: the window finds focus on the control that opened it, and gives it
 * back there when it closes.
 */
export function OpeningSign(): ReactNode {
  return createPortal(
    <DelayedPending>
      <div
        role="status"
        aria-label="Opening"
        data-testid="opening-sign"
        className="pointer-events-none fixed top-safe-center-y left-safe-center-x z-50 max-w-safe-dvw -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover p-4 shadow-md"
      >
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="dots2"
          tone="muted"
        />
      </div>
    </DelayedPending>,
    document.body,
  );
}
