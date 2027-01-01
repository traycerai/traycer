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
        className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center"
      >
        <span className="rounded-lg border border-border bg-popover p-4 shadow-md">
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="dots2"
            tone="muted"
          />
        </span>
      </div>
    </DelayedPending>,
    document.body,
  );
}
