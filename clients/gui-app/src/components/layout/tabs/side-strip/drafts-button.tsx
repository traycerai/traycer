import type { ReactNode } from "react";
import { LayersPlus } from "lucide-react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

/** Opens Drafts: in the task list's line, and in the collapsed sidebar. */
export function DraftsButton(props: {
  readonly size: "icon-xs" | "icon-sm";
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  return (
    <TooltipWrapper
      label="Drafts"
      side={placement?.side ?? "bottom"}
      sideOffset={undefined}
      align={placement?.align}
    >
      <Button
        type="button"
        variant="muted"
        size={props.size}
        aria-label="Drafts"
        data-testid="side-strip-drafts"
        data-layout-passive
        onClick={() => {
          useDesktopDialogStore.getState().openDrafts("button");
        }}
      >
        <LayersPlus aria-hidden className="size-4" />
      </Button>
    </TooltipWrapper>
  );
}
