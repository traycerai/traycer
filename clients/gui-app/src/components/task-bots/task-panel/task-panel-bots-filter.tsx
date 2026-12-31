import { TaskRailBotsContext } from "./task-rail-context";
import { BotsMore } from "./task-panel-bots-more";
import { AttentionContext, tones } from "./task-attention";
import { use, type ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
import { viewTriggerLabel } from "@/components/epic-canvas/sidebar/epic-sidebar-view-menu-shared";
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
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { DEFAULT_SORT_MODE } from "@/lib/epic-sort";
import {
  CHAT_ARCHIVE_VISIBILITY,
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

/**
 * The Bots panel's filter: the statuses to list, with none ticked for every
 * chat; which threads are listed under each bot, the person's own or every
 * one; and whether workers and archived bots are listed. A stored "Archived only"
 * reads as shown.
 */
function BotsFilterMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly trigger: ReactNode;
  readonly side: "top" | "right" | "bottom" | "left";
  readonly align: "start" | "end";
  readonly avoidCollisions: boolean;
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
    <DropdownMenu>
      {props.trigger}
      <DropdownMenuContent
        side={props.side}
        align={props.align}
        sideOffset={8}
        avoidCollisions={props.avoidCollisions}
        className="w-max max-w-64"
      >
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
      </DropdownMenuContent>
    </DropdownMenu>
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

/** The trigger's name and tooltip, which say the count its badge draws. */
function filterLabel(count: number): string {
  return viewTriggerLabel({
    base: "Filter bots",
    filterCount: count,
    // The Bots list has no sort, and Show archived is one of the count.
    sort: DEFAULT_SORT_MODE,
    visibilityLabel: null,
  });
}

/** The filter in the Bots panel's header on the desktop rail. */
export function BotsRailFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const placement = useHeaderMenuPlacement();
  const { count, showWorkers } = useBotsFilterCount(props.epicId, props.tabId);
  return (
    <>
      <BotsMore
        {...props}
        showWorkers={showWorkers}
        size="icon-sm"
        shown={use(TaskRailBotsContext)?.shown === true}
      />
      <BotsFilterMenu
        epicId={props.epicId}
        tabId={props.tabId}
        side={placement.side}
        align={placement.align}
        avoidCollisions={placement.avoidCollisions}
        trigger={
          <TooltipWrapper
            label={filterLabel(count)}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="muted"
                size="icon-sm"
                aria-label={filterLabel(count)}
                data-testid="task-panel-bots-filter"
                className="relative shrink-0"
              >
                <ListFilter className="size-4" />
                <CornerCountBadge count={count} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipWrapper>
        }
      />
    </>
  );
}

/** The filter beside the Bots list's own heading, in the phone's drawer. */
export function BotsListFilter(props: {
  readonly shown: boolean;
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const size = useIsMobileViewport() ? "icon-sm-touch" : "icon-xs";
  const { count, showWorkers } = useBotsFilterCount(props.epicId, props.tabId);
  return (
    <>
      <BotsMore {...props} showWorkers={showWorkers} size={size} />
      <BotsFilterMenu
        epicId={props.epicId}
        tabId={props.tabId}
        side="bottom"
        align="start"
        avoidCollisions
        trigger={
          <TooltipWrapper
            label={filterLabel(count)}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size={size}
                aria-label={filterLabel(count)}
                data-testid="task-panel-bots-filter"
                className="relative"
              >
                <ListFilter />
                <CornerCountBadge count={count} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipWrapper>
        }
      />
    </>
  );
}
