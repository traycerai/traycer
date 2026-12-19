import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

/** The dot before a skill's name: a change waits on it, from Traycer, a repository source, or someone here. */
export function SkillWaitingDot(props: {
  readonly sourcePublisher: string | null;
}): ReactNode {
  const words =
    props.sourcePublisher !== null
      ? `${props.sourcePublisher} has an update.`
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
