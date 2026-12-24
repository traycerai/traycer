import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

/**
 * The Skills page's "Add skill". Off while the person is not yet known to have
 * the environment, and for a viewer, who is told so.
 */
export function AddSkillButton(props: {
  readonly onAdd: (() => void) | null;
}): ReactNode {
  const locked = useViewerLock();
  return (
    <TooltipWrapper
      label={locked}
      side="bottom"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={locked === null && props.onAdd === null}
        {...unavailableAria(locked)}
        className="aria-disabled:opacity-50"
        onClick={props.onAdd ?? undefined}
      >
        <Plus />
        Add skill
      </Button>
    </TooltipWrapper>
  );
}
