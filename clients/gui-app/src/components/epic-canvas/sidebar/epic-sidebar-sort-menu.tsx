import {
  ArrowDownWideNarrow,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
} from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useColumnOverlayPlacement,
  useHeaderMenuPlacement,
} from "@/components/layout/column-edge-context";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ARTIFACT_SORT_FIELDS } from "@/lib/epic-sort";
import { OrderingDetail } from "./epic-sidebar-view-menu-details";
import { sortSummary, viewTriggerLabel } from "./epic-sidebar-view-menu-shared";
import {
  isSortModeActive,
  useArtifactSort,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";

const TWO_COLUMN_MENU_MIN_AVAILABLE_PX = 520;
const VIEW_MENU_CONTENT_CLASS =
  "w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-64 overflow-y-auto";
const VIEW_MENU_MAX_HEIGHT = "min(70vh, 28rem)";

function OrderingEntry(props: {
  readonly drillIn: boolean;
  readonly summary: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  const [subOpen, setSubOpen] = useState(false);
  const placement = useColumnOverlayPlacement("row");
  if (props.drillIn) {
    return (
      <DropdownMenuItem
        className="grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-1.5"
        onSelect={(event) => {
          event.preventDefault();
          props.onOpen();
        }}
      >
        <span className="min-w-0 truncate">Ordering</span>
        <span className="min-w-0 truncate text-right text-ui-xs text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground">
          {props.summary}
        </span>
        <ChevronRight className="size-3.5 justify-self-end" />
      </DropdownMenuItem>
    );
  }

  return (
    <DropdownMenuSub open={subOpen} onOpenChange={setSubOpen}>
      <DropdownMenuSubTrigger
        className="grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center [&>svg:last-child]:ml-0 [&>svg:last-child]:justify-self-end"
        onClick={() => setSubOpen(true)}
      >
        <span className="min-w-0 truncate">Ordering</span>
        <span className="min-w-0 truncate text-right text-ui-xs text-muted-foreground group-data-open:text-accent-foreground">
          {props.summary}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        sideOffset={8}
        alignOffset={-4}
        avoidCollisions={placement?.side === "left"}
        className="min-w-52"
      >
        {props.children}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function ArtifactSortMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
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

  const open = usePanelHeaderMenuOpen(tabId, "artifacts", "filter");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const [drillIn, setDrillIn] = useState(false);
  const [orderingOpen, setOrderingOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        const triggerRight =
          trigger.current?.getBoundingClientRect().right ?? 0;
        setDrillIn(
          window.innerWidth - triggerRight < TWO_COLUMN_MENU_MIN_AVAILABLE_PX,
        );
      } else {
        setOrderingOpen(false);
      }
      setMenuOpen(tabId, "artifacts", "filter", nextOpen);
    },
    [setMenuOpen, tabId],
  );

  const placement = useHeaderMenuPlacement();
  const label = viewTriggerLabel({
    base: "Sort artifacts",
    filterCount: 0,
    sort,
    visibilityLabel: null,
  });
  const ordering = (
    <OrderingDetail
      fields={ARTIFACT_SORT_FIELDS}
      sort={sort}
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
            ref={trigger}
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={label}
            className="shrink-0"
          >
            <ArrowDownWideNarrow className="size-4" />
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
        {orderingOpen ? (
          <>
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                setOrderingOpen(false);
              }}
            >
              <ChevronLeft className="size-4" />
              Back
              <DropdownMenuShortcut>Ordering</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {ordering}
          </>
        ) : (
          <>
            <OrderingEntry
              drillIn={drillIn}
              summary={sortSummary(sort)}
              onOpen={() => setOrderingOpen(true)}
            >
              {ordering}
            </OrderingEntry>
            {isSortModeActive(sort) ? (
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
