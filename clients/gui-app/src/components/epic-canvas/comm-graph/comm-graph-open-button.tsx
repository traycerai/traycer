/**
 * Opens the task's communication graph (the office) from the task's "…" menu.
 *
 * DEDUPING BY CONSTRUCTION: `makeCommGraphTileRef` derives the tile's content id
 * from the epic, and `openTile` focuses an existing tab with that id rather than
 * minting a second one. That matters beyond tidiness - per-tile state keyed on
 * the content id (the graph's persisted viewport) would otherwise be written by
 * two tabs at once, so panning one would move the other.
 */
import { Building2 } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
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
