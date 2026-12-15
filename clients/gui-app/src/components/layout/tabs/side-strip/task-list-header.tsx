import type { ReactNode } from "react";
import { ListFilter, Plus } from "lucide-react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  TooltipsOnVisibleFocusContext,
  TooltipWrapper,
} from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  SIDE_STRIP_INSET_CLASS,
  SIDE_STRIP_TOP_LABEL_DELAY_MS,
} from "./side-strip-tokens";
import {
  TASK_LIST_GROUPINGS,
  type TaskListGroupBy,
} from "./task-list-grouping";

/**
 * The line over the task list: "Tasks" and how many rows it lists, then at
 * its end the view options and the plus. The label stays "Tasks" whatever
 * the grouping. The view options are drawn only while a grouping other than
 * "none" would split the list; the plus starts a new task as every other New
 * Task control does.
 */
export function TaskListHeader(props: {
  /** The rows the list holds, the draft not counted. */
  readonly count: number;
  /** The grouping drawn. */
  readonly groupBy: TaskListGroupBy;
  /** The groupings that split the list, "none" first. */
  readonly groupings: readonly TaskListGroupBy[];
  readonly onNewTask: () => void;
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  return (
    // The pointer crosses this line on its way to the list, so its labels
    // wait as long as the top block's.
    <TooltipProvider
      delayDuration={SIDE_STRIP_TOP_LABEL_DELAY_MS}
      skipDelayDuration={0}
    >
      <div
        data-testid="task-list-header"
        className={cn(SIDE_STRIP_INSET_CLASS, "flex h-8 shrink-0 items-center")}
      >
        {/* Inset as a row's title is, so the label lines up with the names. */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 ps-2">
          <span className="truncate text-ui-xs font-normal tracking-wide text-muted-foreground uppercase">
            Tasks
          </span>
          <span
            data-testid="task-list-count"
            className="shrink-0 text-ui-xs text-muted-foreground tabular-nums"
          >
            {props.count}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
          {props.groupings.length > 1 ? (
            <TaskListViewOptions
              groupBy={props.groupBy}
              groupings={props.groupings}
            />
          ) : null}
          <TooltipWrapper
            label={NEW_TASK_LABEL}
            side={placement?.side ?? "bottom"}
            sideOffset={undefined}
            align={placement?.align}
          >
            <Button
              type="button"
              variant="muted"
              size="icon-xs"
              aria-label={NEW_TASK_LABEL}
              data-testid="task-list-new-task"
              data-layout-passive
              onClick={props.onNewTask}
            >
              <Plus aria-hidden className="size-4" />
            </Button>
          </TooltipWrapper>
        </div>
      </div>
    </TooltipProvider>
  );
}

const NEW_TASK_LABEL = "New task";
const VIEW_OPTIONS_LABEL = "View options";

/**
 * The view icon and its menu: Group by, offering only the groupings that
 * split the list, then "Reset to default". The icon carries a dot while the
 * list is grouped.
 */
function TaskListViewOptions(props: {
  readonly groupBy: TaskListGroupBy;
  readonly groupings: readonly TaskListGroupBy[];
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const offered = (groupBy: TaskListGroupBy): boolean =>
    props.groupings.includes(groupBy);
  const setGroupBy = (groupBy: TaskListGroupBy): void => {
    useSideTabStripStore.getState().setGroupBy(groupBy);
  };
  return (
    <DropdownMenu>
      {/* Its label shows on hover and on a focus that shows, not on the
          focus the menu hands back as it closes. */}
      <TooltipsOnVisibleFocusContext.Provider value>
        <DropdownMenuTrigger asChild>
          <TooltipWrapper
            label={VIEW_OPTIONS_LABEL}
            side={placement?.side ?? "bottom"}
            sideOffset={undefined}
            align={placement?.align}
          >
            <Button
              type="button"
              variant="muted"
              size="icon-xs"
              aria-label={VIEW_OPTIONS_LABEL}
              data-testid="task-list-view-options"
              data-grouped={props.groupBy === "none" ? undefined : true}
              data-layout-passive
            >
              <span className="relative flex">
                <ListFilter aria-hidden className="size-4" />
                {props.groupBy === "none" ? null : (
                  <span
                    aria-hidden
                    className="absolute -top-px -right-px size-1.5 rounded-full bg-info"
                  />
                )}
              </span>
            </Button>
          </TooltipWrapper>
        </DropdownMenuTrigger>
      </TooltipsOnVisibleFocusContext.Provider>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>Group by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={props.groupBy}
          onValueChange={(value) => {
            const groupBy = TASK_LIST_GROUPINGS.find(
              (grouping) => grouping === value,
            );
            if (groupBy !== undefined) setGroupBy(groupBy);
          }}
        >
          <DropdownMenuRadioItem value="none">None</DropdownMenuRadioItem>
          {offered("environment") ? (
            <DropdownMenuRadioItem value="environment">
              Environment
            </DropdownMenuRadioItem>
          ) : null}
          {offered("ownership") ? (
            <DropdownMenuRadioItem value="ownership">
              Ownership
            </DropdownMenuRadioItem>
          ) : null}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            setGroupBy("none");
          }}
        >
          Reset to default
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
