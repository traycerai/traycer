import { ArrowDownWideNarrow, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OrderingDetail } from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-details";
import { viewTriggerLabel } from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-shared";
import { ARTIFACT_SORT_FIELDS } from "@/lib/epic-sort";
import {
  isSortModeActive,
  useArtifactSort,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";

export function SwitcherArtifactsViewMenu(props: { readonly epicId: string }) {
  const { epicId } = props;
  const sort = useArtifactSort(epicId);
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
          aria-label={viewTriggerLabel({
            base: "Sort artifacts",
            filterCount: 0,
            sort,
            visibilityLabel: null,
          })}
          data-testid="switcher-artifacts-view-menu"
        >
          <ArrowDownWideNarrow className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-w-64 min-w-52 overflow-y-auto"
        style={{ maxHeight: "min(50dvh, 20rem)" }}
        data-testid="switcher-artifacts-view-menu-content"
      >
        <OrderingDetail
          fields={ARTIFACT_SORT_FIELDS}
          sort={sort}
          onFieldChange={(field) => setArtifactSortField(epicId, field)}
          onToggleDirection={() => toggleArtifactSortDirection(epicId)}
        />
        {isSortModeActive(sort) ? (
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
