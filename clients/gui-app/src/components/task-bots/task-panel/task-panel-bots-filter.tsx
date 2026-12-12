import type { ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useBotsWorkersView,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";

const FILTER_LABEL = "Filter bots";

/** Keeps the menu open, so the person can set more than one option. */
function keepMenuOpen(event: Event): void {
  event.preventDefault();
}

/**
 * The Bots panel's filter: each bot's workers listed under it, only the ones
 * at work among them, and the archived bots and workers. The archive view is
 * the task's one, which the Workers panel shares.
 */
function BotsFilterMenu(props: {
  readonly epicId: string;
  readonly trigger: ReactNode;
  readonly side: "top" | "right" | "bottom" | "left";
  readonly align: "start" | "end";
  readonly avoidCollisions: boolean;
}): ReactNode {
  const { epicId } = props;
  const view = useBotsWorkersView(epicId);
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const setView = (showWorkers: boolean, workingOnly: boolean): void => {
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(epicId, { showWorkers, workingOnly });
  };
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
        <DropdownMenuCheckboxItem
          checked={view.showWorkers}
          onSelect={keepMenuOpen}
          onCheckedChange={(checked) => {
            setView(checked, view.workingOnly);
          }}
        >
          Show workers
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={view.showWorkers && view.workingOnly}
          disabled={!view.showWorkers}
          onSelect={keepMenuOpen}
          onCheckedChange={(checked) => {
            setView(view.showWorkers, checked);
          }}
        >
          Working only
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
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

/** How many of the filter's options are on, for its trigger's badge. */
function useBotsFilterCount(epicId: string): number {
  const view = useBotsWorkersView(epicId);
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  return (
    Number(view.showWorkers) +
    Number(view.showWorkers && view.workingOnly) +
    Number(showArchived)
  );
}

/** The filter in the Bots panel's header on the desktop rail. */
export function BotsRailFilter(props: { readonly epicId: string }): ReactNode {
  const placement = useHeaderMenuPlacement();
  const count = useBotsFilterCount(props.epicId);
  return (
    <BotsFilterMenu
      epicId={props.epicId}
      side={placement.side}
      align={placement.align}
      avoidCollisions={placement.avoidCollisions}
      trigger={
        <TooltipWrapper
          label={FILTER_LABEL}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label={FILTER_LABEL}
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
  );
}

/** The filter beside the Bots list's own heading, in the phone's drawer. */
export function BotsListFilter(props: { readonly epicId: string }): ReactNode {
  const phone = useIsMobileViewport();
  const count = useBotsFilterCount(props.epicId);
  return (
    <BotsFilterMenu
      epicId={props.epicId}
      side="bottom"
      align="start"
      avoidCollisions
      trigger={
        <TooltipWrapper
          label={FILTER_LABEL}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size={phone ? "icon-sm-touch" : "icon-xs"}
              aria-label={FILTER_LABEL}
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
  );
}
