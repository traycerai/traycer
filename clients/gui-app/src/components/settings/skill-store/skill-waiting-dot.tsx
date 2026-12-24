import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

/** The dot before a skill's name, which says what waits on it. */
export function SkillWaitingDot(props: { readonly words: string }): ReactNode {
  return (
    <TooltipWrapper
      label={props.words}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <span className="order-first flex shrink-0">
        <span aria-hidden className="size-1.5 rounded-full bg-info" />
        <span className="sr-only">{props.words}</span>
      </span>
    </TooltipWrapper>
  );
}
