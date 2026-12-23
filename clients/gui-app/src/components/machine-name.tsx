import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { shortMachineName } from "@/lib/host/short-machine-name";

/** A computer's short name, with its full one on hover where that says more. */
export function MachineName(props: {
  readonly name: string;
  readonly className: string | undefined;
}): ReactNode {
  const short = shortMachineName(props.name);
  return (
    <TooltipWrapper
      label={short === props.name ? undefined : props.name}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className={props.className}>{short}</span>
    </TooltipWrapper>
  );
}
