import type { ReactNode } from "react";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

export function HostOptionRow(props: {
  readonly host: HostScopeOption;
  readonly choiceName: string;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-2 text-start">
      <HostGlyph host={props.host} className="size-3.5 text-muted-foreground" />
      <span data-slot="host-choice-name" className="min-w-0 truncate">
        {props.choiceName}
      </span>
    </span>
  );
}
