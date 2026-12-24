import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";

/** A control only an admin may use: anyone else is told so on hover. The control itself is off for them. */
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
      {/* A span keeps hover active for the tooltip while the control is off. */}
      <span className="inline-flex max-w-full">{props.children}</span>
    </TooltipWrapper>
  );
}
