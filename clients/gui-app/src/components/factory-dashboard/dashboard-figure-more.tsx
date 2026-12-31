import { useState, type ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

/**
 * A figure that says what it is made of on hover, on focus, and on a press,
 * which is a finger's only way to it.
 */
export function DashboardFigureMore(props: {
  readonly more: string;
  readonly children: ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <TooltipWrapper
      label={props.more}
      side="bottom"
      sideOffset={undefined}
      align="start"
      open={open}
      onOpenChange={setOpen}
    >
      <button
        type="button"
        className="max-w-full cursor-default truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(event) => {
          // The tooltip closes on a press unless the press is spoken for.
          event.preventDefault();
          setOpen(true);
        }}
      >
        {props.children}
      </button>
    </TooltipWrapper>
  );
}
