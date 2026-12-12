import type { ReactNode } from "react";
import { Info, Lock } from "lucide-react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

/**
 * A mark that says something only in its tooltip, the information mark or
 * the frozen lock: its sentence shows on hover and on focus, and it is the
 * mark's name for assistive tech. It does nothing when pressed.
 */
export function InfoTip(props: {
  readonly label: string;
  readonly mark: "info" | "lock";
  readonly side: "top" | "bottom";
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side={props.side}
      sideOffset={undefined}
      align="start"
    >
      <button
        type="button"
        aria-label={props.label}
        className="inline-flex shrink-0 cursor-default items-center text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
      >
        {props.mark === "info" ? (
          <Info className="size-3.5" aria-hidden />
        ) : (
          <Lock className="size-3" aria-hidden />
        )}
      </button>
    </TooltipWrapper>
  );
}
