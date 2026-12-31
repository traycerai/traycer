import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";

/**
 * A control only an admin may use: anyone else is told so on hover and on
 * focus. The control itself is off for them, as `unavailableAria` has it, so
 * that the keyboard reaches it.
 */
export function AdminOnly(props: {
  readonly reviewer: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.reviewer ? null : LOCK_TOOLTIP_MEMBER}
      side="bottom"
      sideOffset={undefined}
      align="end"
    >
      <span
        className={cn(
          "inline-flex max-w-full",
          !props.reviewer && "opacity-50",
        )}
      >
        {props.children}
      </span>
    </TooltipWrapper>
  );
}
