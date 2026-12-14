import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

const CHANGE_WAITING = "A change is waiting.";

export function SkillWaitingDot(): ReactNode {
  return (
    <>
      <TooltipWrapper
        label={CHANGE_WAITING}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <span
          aria-hidden
          className="order-first size-1.5 shrink-0 rounded-full bg-info"
        />
      </TooltipWrapper>
      <span className="sr-only">{CHANGE_WAITING}</span>
    </>
  );
}
