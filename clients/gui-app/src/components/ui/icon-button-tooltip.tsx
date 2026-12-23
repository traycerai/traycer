import { use, type ReactElement, type ReactNode } from "react";
import { LabelledOnHoverContext } from "@/components/ui/labelled-on-hover-context";
import { QuietHint, QuietHintsContext } from "@/components/ui/quiet-hint";
import {
  TooltipWrapper,
  TooltipsOnVisibleFocusContext,
} from "@/components/ui/tooltip-wrapper";

/**
 * An icon-only button's accessible name as its tooltip, unless a tooltip or a
 * hover card around it already labels it. Focus opens it only when it shows,
 * so focus handed back by a closing menu does not.
 */
export function IconButtonTooltip(props: {
  readonly size: string | null;
  readonly label: string | undefined;
  readonly children: ReactElement;
}): ReactNode {
  const labelled = use(LabelledOnHoverContext);
  const quiet = use(QuietHintsContext);
  const iconOnly =
    props.size !== null &&
    props.size !== "icon-pill" &&
    (props.size === "nav-tile" || props.size.startsWith("icon"));
  if (labelled || !iconOnly || props.label === undefined) return props.children;
  if (quiet) {
    return (
      <QuietHint text={props.label} side="top" shownOn="hover">
        {props.children}
      </QuietHint>
    );
  }
  return (
    <TooltipsOnVisibleFocusContext value>
      <TooltipWrapper
        label={props.label}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {props.children}
      </TooltipWrapper>
    </TooltipsOnVisibleFocusContext>
  );
}
