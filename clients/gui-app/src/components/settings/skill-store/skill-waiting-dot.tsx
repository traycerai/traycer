import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

/** The dot before a skill's name: a change waits on it, from Traycer or from someone here. */
export function SkillWaitingDot(props: {
  readonly fromTraycer: boolean;
}): ReactNode {
  const words = props.fromTraycer
    ? "Traycer has an update."
    : "A change is waiting.";
  return (
    <TooltipWrapper
      label={words}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <span className="order-first flex shrink-0">
        <span aria-hidden className="size-1.5 rounded-full bg-info" />
        <span className="sr-only">{words}</span>
      </span>
    </TooltipWrapper>
  );
}
