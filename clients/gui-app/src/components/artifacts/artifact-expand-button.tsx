import { type ReactNode } from "react";
import { Expand } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";

import {
  EXPAND_TOGGLE_ATTRIBUTE,
  useArtifactExpansion,
} from "./artifact-expanded-context";

/**
 * Raises the surface this control sits in over the task
 * (`artifact-expansion.tsx`), and stands down while it is raised - the surface
 * has a Close of its own then, and this button rides up with it.
 *
 * Nothing is rendered without an expansion above, so a surface shown somewhere
 * that cannot raise one has no dead control.
 */
export function ArtifactExpandButton(props: {
  readonly appearance: "icon" | "outline";
}): ReactNode {
  const expansion = useArtifactExpansion();
  const coarsePointer = useCoarsePointer();
  if (expansion === null || expansion.expanded) return null;
  const outline = props.appearance === "outline";
  const iconSize = coarsePointer ? "icon-touch" : "icon-sm";
  return (
    <TooltipWrapper
      label="Expand"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        {...{ [EXPAND_TOGGLE_ATTRIBUTE]: "" }}
        type="button"
        variant={outline ? "outline" : "ghost"}
        size={outline ? "sm" : iconSize}
        aria-label="Expand"
        onClick={() => expansion.expand("toggle")}
      >
        <Expand className="size-4" />
        {outline ? "Expand" : null}
      </Button>
    </TooltipWrapper>
  );
}
