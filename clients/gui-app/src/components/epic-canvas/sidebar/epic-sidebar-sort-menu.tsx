import { ListFilter, RotateCcw } from "lucide-react";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { usePanelHeaderSearchQuery } from "@/stores/epics/panel-header-search-store";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { ARTIFACT_SORT_FIELDS } from "@/lib/epic-sort";
import {
  ArtifactTypeDetail,
  OrderingDetail,
  ViewMenuBadge,
} from "./epic-sidebar-view-menu-details";
import {
  FixedOrderingEntry,
  ViewDetailPage,
  ViewEntry,
} from "./epic-sidebar-view-menu-entry";
import {
  artifactViewTriggerLabel,
  sortSummary,
} from "./epic-sidebar-view-menu-shared";
import { useViewMenuDetail } from "./use-view-menu-detail";
import {
  isSortModeActive,
  useArtifactSort,
  useArtifactTypeFilter,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";

const VIEW_MENU_CONTENT_CLASS =
  "w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-64 overflow-y-auto";
const VIEW_MENU_MAX_HEIGHT =
  "min(70vh, 28rem, var(--radix-dropdown-menu-content-available-height))";

function typeSummary(kinds: readonly EpicArtifactKind[]): string {
  if (kinds.length === 0) return "All";
  if (kinds.length === 1) return EPIC_NODE_LABELS[kinds[0]];
  return `${kinds.length} selected`;
}

export function ArtifactSortMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
  const sort = useArtifactSort(epicId);
  const searching =
    usePanelHeaderSearchQuery(tabId, "artifacts").trim().length > 0;
  const kinds = useArtifactTypeFilter(epicId);
  const setArtifactSortField = useLeftPanelStore(
    (state) => state.setArtifactSortField,
  );
  const toggleArtifactSortDirection = useLeftPanelStore(
    (state) => state.toggleArtifactSortDirection,
  );
  const resetArtifactView = useLeftPanelStore(
    (state) => state.resetArtifactView,
  );

  const open = usePanelHeaderMenuOpen(tabId, "artifacts", "filter");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const {
    triggerRef,
    drillIn,
    detail,
    setDetail,
    handleOpenChange: handleDetailOpenChange,
  } = useViewMenuDetail<"Ordering" | "Type">();
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      handleDetailOpenChange(nextOpen);
      setMenuOpen(tabId, "artifacts", "filter", nextOpen);
    },
    [handleDetailOpenChange, setMenuOpen, tabId],
  );

  const placement = useHeaderMenuPlacement();
  const fixedOrder = searching || kinds.length > 0;
  const label = artifactViewTriggerLabel(sort, kinds.length, fixedOrder);
  const ordering = (
    <OrderingDetail
      fields={ARTIFACT_SORT_FIELDS}
      sort={sort}
      onCustom={null}
      rowClassName={undefined}
      onFieldChange={(field) => setArtifactSortField(epicId, field)}
      onToggleDirection={() => toggleArtifactSortDirection(epicId)}
    />
  );

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <TooltipWrapper
        label={label}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={label}
            className="relative shrink-0"
          >
            <ListFilter className="size-4" />
            <ViewMenuBadge filterCount={kinds.length} />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={placement.side}
        align={placement.align}
        sideOffset={8}
        avoidCollisions={placement.avoidCollisions}
        className={VIEW_MENU_CONTENT_CLASS}
        style={{ maxHeight: VIEW_MENU_MAX_HEIGHT }}
        data-testid="epic-sidebar-artifact-view-menu"
      >
        {detail !== null ? (
          <ViewDetailPage
            title={detail}
            rowClassName={undefined}
            onBack={() => setDetail(null)}
          >
            {detail === "Ordering" ? (
              ordering
            ) : (
              <ArtifactTypeDetail epicId={epicId} />
            )}
          </ViewDetailPage>
        ) : (
          <>
            {fixedOrder ? (
              <FixedOrderingEntry
                order={searching ? "Relevance" : "Results order"}
                rowClassName={undefined}
              />
            ) : (
              <ViewEntry
                label="Ordering"
                drillIn={drillIn}
                summary={sortSummary(sort)}
                rowClassName={undefined}
                onOpen={() => setDetail("Ordering")}
              >
                {ordering}
              </ViewEntry>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Filters</DropdownMenuLabel>
            <ViewEntry
              label="Type"
              drillIn={drillIn}
              summary={typeSummary(kinds)}
              rowClassName={undefined}
              onOpen={() => setDetail("Type")}
            >
              <ArtifactTypeDetail epicId={epicId} />
            </ViewEntry>
            {kinds.length > 0 || isSortModeActive(sort) ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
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
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
