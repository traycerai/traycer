/**
 * Opens the task's communication graph (the office) from the task's "…" menu,
 * or from its icon in the task column's header.
 *
 * DEDUPING BY CONSTRUCTION: `makeCommGraphTileRef` derives the tile's content id
 * from the epic, and `openTile` focuses an existing tab with that id rather than
 * minting a second one. That matters beyond tidiness - per-tile state keyed on
 * the content id (the graph's persisted viewport) would otherwise be written by
 * two tabs at once, so panning one would move the other.
 */
import { Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenCommunicationGraph } from "./use-open-communication-graph";

export function CommGraphOpenMenuItem(props: {
  readonly epicId: string;
  readonly disabled: boolean;
}) {
  const openGraph = useOpenCommunicationGraph(props.epicId);

  return (
    <DropdownMenuItem
      disabled={props.disabled}
      onSelect={openGraph}
      data-testid="epic-sidebar-more-open-comm-graph"
    >
      <Building2 className="size-4" />
      Worker office
    </DropdownMenuItem>
  );
}

export function CommGraphOpenIconButton(props: { readonly epicId: string }) {
  const openGraph = useOpenCommunicationGraph(props.epicId);

  return (
    <TooltipWrapper
      label="Worker office"
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label="Worker office"
        data-testid="comm-graph-open-icon-button"
        onClick={openGraph}
      >
        <Building2 />
      </Button>
    </TooltipWrapper>
  );
}
