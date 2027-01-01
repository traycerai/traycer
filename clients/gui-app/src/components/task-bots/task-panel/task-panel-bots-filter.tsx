import { BotsMore } from "./task-panel-bots-more";
import { AttentionContext, tones } from "./task-attention";
import { TaskBotsSearchingContext } from "./task-rail-context";
import { use, type ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
import { OrderingDetail } from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-details";
import {
  FixedOrderingEntry,
  ViewDetailPage,
  ViewEntry,
} from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-entry";
import {
  CUSTOM_ORDERING_LABEL,
  sortSummary,
  viewTriggerLabel,
} from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-shared";
import { useViewMenuDetail } from "@/components/epic-canvas/sidebar/use-view-menu-detail";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useChooseTaskBotsOrdering,
  useTaskBotsOrdering,
} from "@/hooks/organization/organization-bot-orders";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  BOTS_ORDERING_FIELDS,
  botsOrderingWithField,
  type BotsOrdering,
} from "@/lib/bots-in-tasks/bots-ordering";
import { cn } from "@/lib/utils";
import {
  CHAT_ARCHIVE_VISIBILITY,
  flipDirection,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  useTaskPanelStore,
  useTaskBotsFilters,
} from "@/stores/task-bots/task-panel-store";

/**
 * A row a finger can take: 44px on a coarse pointer, whatever the root font
 * size, where the menu's own rem floor comes out shorter.
 */
const TOUCH_ROW_CLASS = "pointer-coarse:min-h-[44px]";

/** Keeps the menu open, so the person can set more than one option. */
function keepMenuOpen(event: Event): void {
  event.preventDefault();
}

/** The Bots list's ordering: Custom, or a sort and its direction. */
function BotsOrderingDetail(props: {
  readonly epicId: string;
  readonly ordering: BotsOrdering;
}): ReactNode {
  const { epicId, ordering } = props;
  const choose = useChooseTaskBotsOrdering(epicId);
  return (
    <OrderingDetail
      fields={BOTS_ORDERING_FIELDS}
      sort={ordering}
      rowClassName={TOUCH_ROW_CLASS}
      onCustom={() => choose(null)}
      onFieldChange={(field) => choose(botsOrderingWithField(ordering, field))}
      onToggleDirection={() => {
        if (ordering === null) return;
        choose({
          ...ordering,
          direction: flipDirection(ordering.direction),
        });
      }}
    />
  );
}

/**
 * What the Bots list shows: the statuses to list, with none ticked for every
 * chat; which threads are listed under each bot, the person's own or every
 * one; and whether workers and archived bots are listed. A stored "Archived only"
 * reads as shown.
 */
function BotsFilterRows(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const { threadFilter, showWorkers } = useTaskBotsFilters(tabId);
  const { counts, filter, setFilter } = use(AttentionContext);
  // A ticked status stays listed with no chat left in it, so it can be unticked.
  const listed = tones.filter(
    (tone) => counts[tone] > 0 || filter.includes(tone),
  );
  return (
    <>
      {listed.map((tone) => {
        const ticked = filter.includes(tone);
        return (
          <DropdownMenuCheckboxItem
            key={tone}
            className={TOUCH_ROW_CLASS}
            checked={ticked}
            onSelect={keepMenuOpen}
            onCheckedChange={() =>
              setFilter(
                ticked
                  ? filter.filter((other) => other !== tone)
                  : [...filter, tone],
              )
            }
          >
            {
              {
                "needs-you": "Needs you",
                failed: "Failed",
                unread: "Unread",
              }[tone]
            }{" "}
            · {counts[tone]}
          </DropdownMenuCheckboxItem>
        );
      })}
      {listed.length === 0 ? null : <DropdownMenuSeparator />}
      <DropdownMenuRadioGroup
        value={threadFilter}
        onValueChange={(value) => {
          if (value === "mine" || value === "all") {
            useTaskPanelStore.getState().setThreadFilter(tabId, value);
          }
        }}
      >
        <DropdownMenuRadioItem
          value="mine"
          onSelect={keepMenuOpen}
          className={TOUCH_ROW_CLASS}
        >
          My threads
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem
          value="all"
          onSelect={keepMenuOpen}
          className={TOUCH_ROW_CLASS}
        >
          All threads
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        className={TOUCH_ROW_CLASS}
        checked={showWorkers}
        onSelect={keepMenuOpen}
        onCheckedChange={(checked) =>
          useTaskPanelStore.getState().setShowWorkers(tabId, checked)
        }
      >
        Show workers
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem
        className={TOUCH_ROW_CLASS}
        checked={showArchived}
        onSelect={keepMenuOpen}
        onCheckedChange={(checked) => {
          useLeftPanelStore
            .getState()
            .setChatArchiveVisibility(
              epicId,
              checked
                ? CHAT_ARCHIVE_VISIBILITY.All
                : CHAT_ARCHIVE_VISIBILITY.Unarchived,
            );
        }}
      >
        Show archived
      </DropdownMenuCheckboxItem>
    </>
  );
}

/**
 * How many of the filter's options are off their default, for its trigger's
 * badge: each ticked status, All threads, Show workers, and Show archived.
 */
function useBotsFilterCount(epicId: string, tabId: string) {
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const { threadFilter, showWorkers } = useTaskBotsFilters(tabId);
  const { filter } = use(AttentionContext);
  const count =
    filter.length +
    Number(showArchived) +
    Number(threadFilter === "all") +
    Number(showWorkers);
  return { count, showWorkers };
}

/**
 * The trigger's name and tooltip, which say the count its badge draws and,
 * with no badge of its own, the sort the list is in.
 */
function filterLabel(count: number, sort: BotsOrdering): string {
  return viewTriggerLabel({
    base: "Filter bots",
    filterCount: count,
    sort,
    // Show archived is one of the count.
    visibilityLabel: null,
  });
}

/**
 * The Bots header's menus. The filter's leads with the list's ordering, which
 * a search fixes.
 */
function BotsFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly size: "icon-sm" | "icon-xs" | "icon-sm-touch";
}): ReactNode {
  const { epicId, tabId, size } = props;
  const rail = size === "icon-sm";
  const placement = useHeaderMenuPlacement();
  const { count, showWorkers } = useBotsFilterCount(epicId, tabId);
  const ordering = useTaskBotsOrdering(epicId);
  const searching = use(TaskBotsSearchingContext)?.searching === true;
  const { triggerRef, drillIn, detail, setDetail, handleOpenChange } =
    useViewMenuDetail<"Ordering">();
  const label = filterLabel(count, searching ? null : ordering);
  const orderingDetail = (
    <BotsOrderingDetail epicId={epicId} ordering={ordering} />
  );
  return (
    <>
      <BotsMore {...props} showWorkers={showWorkers} />
      <DropdownMenu onOpenChange={handleOpenChange}>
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
              variant={rail ? "muted" : "ghost"}
              size={size}
              aria-label={label}
              data-testid="task-panel-bots-filter"
              className={cn("relative", rail && "shrink-0")}
            >
              <ListFilter className={rail ? "size-4" : undefined} />
              <CornerCountBadge count={count} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent
          side={rail ? placement.side : "bottom"}
          align={rail ? placement.align : "start"}
          sideOffset={8}
          avoidCollisions={!rail || placement.avoidCollisions}
          className="w-max max-w-64"
        >
          {detail !== null ? (
            <ViewDetailPage
              title={detail}
              rowClassName={TOUCH_ROW_CLASS}
              onBack={() => setDetail(null)}
            >
              {orderingDetail}
            </ViewDetailPage>
          ) : (
            <>
              {searching ? (
                <FixedOrderingEntry
                  order="Relevance"
                  rowClassName={TOUCH_ROW_CLASS}
                />
              ) : (
                <ViewEntry
                  label="Ordering"
                  drillIn={drillIn}
                  summary={
                    ordering === null
                      ? CUSTOM_ORDERING_LABEL
                      : sortSummary(ordering)
                  }
                  rowClassName={TOUCH_ROW_CLASS}
                  onOpen={() => setDetail("Ordering")}
                >
                  {orderingDetail}
                </ViewEntry>
              )}
              <DropdownMenuSeparator />
              <BotsFilterRows epicId={epicId} tabId={tabId} />
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** The filter in the Bots panel's header on the desktop rail. */
export function BotsRailFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  return <BotsFilter {...props} size="icon-sm" />;
}

/** The filter beside the Bots list's own heading, in the phone's drawer. */
export function BotsListFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const size = useIsMobileViewport() ? "icon-sm-touch" : "icon-xs";
  return <BotsFilter {...props} size={size} />;
}
