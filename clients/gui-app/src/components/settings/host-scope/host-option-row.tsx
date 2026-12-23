import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

export function HostOptionRow(props: {
  readonly host: HostScopeOption;
  readonly choiceName: string;
  /** The machine's whole name, on hover where `choiceName` is a short one. */
  readonly fullName: string;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-2 text-start">
      <HostGlyph host={props.host} className="size-3.5 text-muted-foreground" />
      <TooltipWrapper
        label={props.fullName === props.choiceName ? null : props.fullName}
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <span data-slot="host-choice-name" className="min-w-0 truncate">
          {props.choiceName}
        </span>
      </TooltipWrapper>
    </span>
  );
}
