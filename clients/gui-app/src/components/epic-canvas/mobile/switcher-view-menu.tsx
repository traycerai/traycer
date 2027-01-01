import { ListFilter, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ArtifactTypeDetail,
  OrderingDetail,
  ViewMenuBadge,
} from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-details";
import { FixedOrderingEntry } from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-entry";
import { artifactViewTriggerLabel } from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-shared";
import { ARTIFACT_SORT_FIELDS } from "@/lib/epic-sort";
import {
  isSortModeActive,
  useArtifactSort,
  useArtifactTypeFilter,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";

export function SwitcherArtifactsViewMenu(props: {
  readonly epicId: string;
  readonly searching: boolean;
  readonly indexed: boolean;
}) {
  const { epicId } = props;
  const sort = useArtifactSort(epicId);
  const kinds = useArtifactTypeFilter(epicId);
  const fixedOrder = props.searching || (props.indexed && kinds.length > 0);
  const setArtifactSortField = useLeftPanelStore(
    (state) => state.setArtifactSortField,
  );
  const toggleArtifactSortDirection = useLeftPanelStore(
    (state) => state.toggleArtifactSortDirection,
  );
  const resetArtifactView = useLeftPanelStore(
    (state) => state.resetArtifactView,
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          className="relative"
          aria-label={artifactViewTriggerLabel(sort, kinds.length, fixedOrder)}
          data-testid="switcher-artifacts-view-menu"
        >
          <ListFilter className="size-4" />
          <ViewMenuBadge filterCount={kinds.length} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-w-64 min-w-52 overflow-y-auto"
        style={{ maxHeight: "min(50dvh, 20rem)" }}
        data-testid="switcher-artifacts-view-menu-content"
      >
        {fixedOrder ? (
          <FixedOrderingEntry
            order={props.searching ? "Relevance" : "Results order"}
            rowClassName={undefined}
          />
        ) : (
          <OrderingDetail
            fields={ARTIFACT_SORT_FIELDS}
            sort={sort}
            onCustom={null}
            rowClassName={undefined}
            onFieldChange={(field) => setArtifactSortField(epicId, field)}
            onToggleDirection={() => toggleArtifactSortDirection(epicId)}
          />
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Type</DropdownMenuLabel>
        <ArtifactTypeDetail epicId={epicId} />
        {kinds.length > 0 || isSortModeActive(sort) ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="switcher-artifacts-reset-view"
              onSelect={(event) => {
                event.preventDefault();
                resetArtifactView(epicId);
              }}
            >
              <RotateCcw className="size-4" />
              Reset view
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
