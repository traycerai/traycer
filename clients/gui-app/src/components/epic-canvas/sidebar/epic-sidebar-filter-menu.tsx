/**
 * Stable, nested view menus for the Agents and Artifacts section headers.
 *
 * The trigger is always visible and always last in its header action cluster.
 * Root rows summarize the current view; supported details open to the right via
 * Radix submenus. When there is not enough room for two menu columns, the same
 * root drills into a detail page with Back instead of flipping left.
 */
import { ChevronLeft, ChevronRight, ListFilter, RotateCcw } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  useColumnOverlayGeometry,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SortField } from "@/lib/epic-sort";
import { STATUS_LABELS } from "./epic-sidebar-tree-shared";
import { ArtifactDetailContent } from "./epic-sidebar-view-menu-details";
import { CornerCountBadge } from "@/components/corner-count-badge";
import {
  ARTIFACT_DETAIL_LABELS,
  ARTIFACT_READ_OPTIONS,
  selectedSummary,
  sortSummary,
  viewTriggerLabel,
  type ArtifactViewDetail,
} from "./epic-sidebar-view-menu-shared";
import {
  artifactFilterCount,
  isArtifactFilterActive,
  isSortModeActive,
  useArtifactFilter,
  useArtifactSort,
  useLeftPanelStore,
  type ArtifactReadFilter,
  type ArtifactStatusFilter,
} from "@/stores/epics/left-panel-store";
import { type LeftPanelId } from "@/lib/left-panel-ids";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";

const TWO_COLUMN_MENU_MIN_AVAILABLE_PX = 520;
const VIEW_MENU_CONTENT_CLASS =
  "w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-64 overflow-y-auto";
const VIEW_MENU_MAX_HEIGHT = "min(70vh, 28rem)";

interface ViewMenuState<TDetail extends string> {
  readonly open: boolean;
  readonly drillIn: boolean;
  readonly detail: TDetail | null;
  readonly setTriggerElement: (element: HTMLButtonElement | null) => void;
  readonly handleOpenChange: (open: boolean) => void;
  readonly openDetail: (detail: TDetail) => void;
  readonly closeDetail: () => void;
}

function useViewMenuState<TDetail extends string>(
  tabId: string,
  panelId: LeftPanelId,
): ViewMenuState<TDetail> {
  const open = usePanelHeaderMenuOpen(tabId, panelId, "filter");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const [drillIn, setDrillIn] = useState(false);
  const [detail, setDetail] = useState<TDetail | null>(null);
  const [triggerElement, setTriggerElement] =
    useState<HTMLButtonElement | null>(null);
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        const triggerRight = triggerElement?.getBoundingClientRect().right ?? 0;
        setDrillIn(
          window.innerWidth - triggerRight < TWO_COLUMN_MENU_MIN_AVAILABLE_PX,
        );
      } else {
        setDetail(null);
      }
      setMenuOpen(tabId, panelId, "filter", nextOpen);
    },
    [panelId, setMenuOpen, tabId, triggerElement],
  );

  const openDetail = useCallback((nextDetail: TDetail) => {
    setDetail(nextDetail);
  }, []);
  const closeDetail = useCallback(() => setDetail(null), []);

  return {
    open,
    drillIn,
    detail,
    setTriggerElement,
    handleOpenChange,
    openDetail,
    closeDetail,
  };
}

function ViewMenuTrigger(props: {
  readonly filterCount: number;
  readonly label: string;
  readonly setTriggerElement: (element: HTMLButtonElement | null) => void;
}) {
  const { filterCount, label, setTriggerElement } = props;
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={setTriggerElement}
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label={label}
          className="relative shrink-0"
        >
          <ListFilter className="size-4" />
          <CornerCountBadge count={filterCount} />
        </Button>
      </DropdownMenuTrigger>
    </TooltipWrapper>
  );
}

function ViewDetailEntry<TDetail extends string>(props: {
  readonly detail: TDetail;
  readonly drillIn: boolean;
  readonly label: string;
  readonly summary: string;
  readonly onOpenDetail: (detail: TDetail) => void;
  readonly children: ReactNode;
}) {
  const [subOpen, setSubOpen] = useState(false);
  if (props.drillIn) {
    return (
      <DropdownMenuItem
        className="grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-1.5"
        onSelect={(event) => {
          event.preventDefault();
          props.onOpenDetail(props.detail);
        }}
      >
        <span className="min-w-0 truncate">{props.label}</span>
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
        <span className="min-w-0 truncate">{props.label}</span>
        <span className="min-w-0 truncate text-right text-ui-xs text-muted-foreground group-data-open:text-accent-foreground">
          {props.summary}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        sideOffset={8}
        alignOffset={-4}
        className="min-w-52"
      >
        {props.children}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function DrillInHeader(props: {
  readonly title: string;
  readonly onBack: () => void;
}) {
  return (
    <>
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault();
          props.onBack();
        }}
      >
        <ChevronLeft className="size-4" />
        Back
        <DropdownMenuShortcut>{props.title}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** Mark all as read, on a phone, then Reset view while there is one to reset. */
function FilterMenuEnd(props: {
  readonly mobile: boolean;
  readonly active: boolean;
  readonly onMarkAllRead: (() => void) | null;
  readonly onReset: () => void;
}) {
  const { active, mobile, onMarkAllRead, onReset } = props;
  if (!mobile && !active) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {mobile ? (
        <DropdownMenuItem
          disabledReason={onMarkAllRead === null ? "Nothing unread" : null}
          onSelect={onMarkAllRead ?? undefined}
        >
          Mark all as read
        </DropdownMenuItem>
      ) : null}
      {active ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            onReset();
          }}
        >
          <RotateCcw className="size-4" />
          Reset view
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

export function ArtifactFilterMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  /** The phone's row; the desktop has it in "…". `null`: nothing is unread. */
  readonly onMarkAllRead: (() => void) | null;
}) {
  const { epicId } = props;
  const filter = useArtifactFilter(epicId);
  const mobile = useIsMobileViewport();
  const sort = useArtifactSort(epicId);
  const toggleArtifactStatus = useLeftPanelStore(
    (state) => state.toggleArtifactStatus,
  );
  const toggleArtifactKind = useLeftPanelStore(
    (state) => state.toggleArtifactKind,
  );
  const setArtifactRead = useLeftPanelStore((state) => state.setArtifactRead);
  const setArtifactSortField = useLeftPanelStore(
    (state) => state.setArtifactSortField,
  );
  const toggleArtifactSortDirection = useLeftPanelStore(
    (state) => state.toggleArtifactSortDirection,
  );
  const resetArtifactView = useLeftPanelStore(
    (state) => state.resetArtifactView,
  );
  const filterActive = isArtifactFilterActive(filter);
  const filterCount = artifactFilterCount(filter);
  const active = filterActive || isSortModeActive(sort);
  const menu = useViewMenuState<ArtifactViewDetail>(props.tabId, "artifacts");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const placement = useColumnOverlayPlacement("top");
  const geometry = useColumnOverlayGeometry({
    trigger: triggerRef,
    content: contentRef,
    preferred: mobile ? undefined : placement?.side,
    open: menu.open,
    minimumWidthRem: 16,
  });
  const setTriggerElement = menu.setTriggerElement;
  const setTrigger = useCallback(
    (node: HTMLButtonElement | null) => {
      triggerRef.current = node;
      setTriggerElement(node);
    },
    [setTriggerElement],
  );

  const detailProps = {
    desktop: !mobile,
    filterStatuses: filter.statuses,
    filterKinds: filter.kinds,
    filterRead: filter.read,
    sort,
    toggleStatus: (status: ArtifactStatusFilter) =>
      toggleArtifactStatus(epicId, status),
    toggleKind: (kind: EpicArtifactKind) => toggleArtifactKind(epicId, kind),
    setRead: (read: ArtifactReadFilter) => setArtifactRead(epicId, read),
    setSortField: (field: SortField) => setArtifactSortField(epicId, field),
    toggleSortDirection: () => toggleArtifactSortDirection(epicId),
  };
  const statusSummary = selectedSummary(
    filter.statuses.map((status) => STATUS_LABELS[status]),
  );
  const kindSummary = selectedSummary(
    filter.kinds.map((kind) => EPIC_NODE_LABELS[kind]),
  );
  const readSummary =
    ARTIFACT_READ_OPTIONS.find((option) => option.value === filter.read)
      ?.label ?? "All";
  const triggerLabel = viewTriggerLabel({
    base: "Filter artifacts",
    filterCount,
    sort,
    // The artifacts panel has no archive-visibility control.
    visibilityLabel: null,
  });

  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.handleOpenChange}>
      <ViewMenuTrigger
        filterCount={filterCount}
        label={triggerLabel}
        setTriggerElement={setTrigger}
      />
      <DropdownMenuContent
        ref={contentRef}
        side={mobile ? "bottom" : geometry.side}
        sideOffset={mobile ? 4 : geometry.offset}
        align={
          mobile || geometry.side === "bottom"
            ? "end"
            : (placement?.align ?? "start")
        }
        className={VIEW_MENU_CONTENT_CLASS}
        style={{ maxHeight: VIEW_MENU_MAX_HEIGHT }}
        data-testid="epic-sidebar-artifact-view-menu"
      >
        {menu.drillIn && menu.detail !== null ? (
          <>
            <DrillInHeader
              title={ARTIFACT_DETAIL_LABELS[menu.detail]}
              onBack={menu.closeDetail}
            />
            <ArtifactDetailContent detail={menu.detail} {...detailProps} />
          </>
        ) : (
          <>
            <ViewDetailEntry
              detail="ordering"
              drillIn={menu.drillIn}
              label="Ordering"
              summary={sortSummary(sort)}
              onOpenDetail={menu.openDetail}
            >
              <ArtifactDetailContent detail="ordering" {...detailProps} />
            </ViewDetailEntry>
            <DropdownMenuLabel className="mt-1">Filters</DropdownMenuLabel>
            <ViewDetailEntry
              detail="status"
              drillIn={menu.drillIn}
              label="Status"
              summary={statusSummary}
              onOpenDetail={menu.openDetail}
            >
              <ArtifactDetailContent detail="status" {...detailProps} />
            </ViewDetailEntry>
            <ViewDetailEntry
              detail="type"
              drillIn={menu.drillIn}
              label="Type"
              summary={kindSummary}
              onOpenDetail={menu.openDetail}
            >
              <ArtifactDetailContent detail="type" {...detailProps} />
            </ViewDetailEntry>
            <ViewDetailEntry
              detail="read"
              drillIn={menu.drillIn}
              label="Read state"
              summary={readSummary}
              onOpenDetail={menu.openDetail}
            >
              <ArtifactDetailContent detail="read" {...detailProps} />
            </ViewDetailEntry>
            <FilterMenuEnd
              mobile={mobile}
              active={active}
              onMarkAllRead={props.onMarkAllRead}
              onReset={() => resetArtifactView(epicId)}
            />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
