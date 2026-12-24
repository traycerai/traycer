import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { cn } from "@/lib/utils";

export function HostOptionRow(props: {
  readonly host: HostScopeOption;
  readonly choiceName: string;
  /**
   * The machine's whole name. Where `choiceName` is a short one it is the
   * tooltip, and what a screen reader hears.
   */
  readonly fullName: string;
  /** Wraps the name, for a row told from another by its name alone. */
  readonly wrapName: boolean;
  /** The start of the machine's id, where another has the same full name. */
  readonly shortId: string | null;
}): ReactNode {
  const shortened = props.fullName !== props.choiceName;
  return (
    <span className="flex min-w-0 items-center gap-2 text-start">
      <HostGlyph host={props.host} className="size-3.5 text-muted-foreground" />
      <TooltipWrapper
        label={shortened ? props.fullName : null}
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <span
          data-slot="host-choice-name"
          aria-hidden={shortened || undefined}
          className={cn(
            "min-w-0",
            props.wrapName ? "wrap-anywhere whitespace-normal" : "truncate",
          )}
        >
          {props.choiceName}
        </span>
      </TooltipWrapper>
      {shortened ? <span className="sr-only">{props.fullName}</span> : null}
      <HostShortId shortId={props.shortId} />
    </span>
  );
}

export function HostShortId(props: {
  readonly shortId: string | null;
}): ReactNode {
  if (props.shortId === null) return null;
  return (
    <>
      {/* For the spoken name, which runs the two together without it. */}{" "}
      <span
        data-slot="host-short-id"
        // The tint of a highlighted or picked row is too close to the muted text.
        className="shrink-0 font-mono text-ui-xs text-muted-foreground in-aria-selected:text-foreground in-data-highlighted:text-foreground"
      >
        {props.shortId}
      </span>
    </>
  );
}
