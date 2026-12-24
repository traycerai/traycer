import { useRef, type ReactNode } from "react";
import { ListFilter, Plus, Search } from "lucide-react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { shortcutHintsVisible } from "@/lib/keybindings/shortcut-hints";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { DraftsButton } from "./drafts-button";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import {
  SIDE_STRIP_INSET_CLASS,
  SIDE_STRIP_TOP_LABEL_DELAY_MS,
} from "./side-strip-tokens";
import {
  DEFAULT_TASK_LIST_GROUP_BY,
  DEFAULT_TASK_LIST_SORT_BY,
  TASK_LIST_GROUPINGS,
  TASK_LIST_SORTS,
} from "./task-list-grouping";

/**
 * The line over the task list: "Tasks" and how many rows it lists, then at
 * its end search, drafts, the view options and the plus. The label stays "Tasks" whatever
 * the grouping. The plus starts a new task as every other New Task control
 * does.
 */
export function TaskListHeader(props: {
  /** The rows the list holds. */
  readonly count: number;
  readonly onNewTask: () => void;
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const inDrawer = useTaskListInDrawer();
  const { openHistory } = useSystemTabModalActions();
  const newTaskChord = useShownChord("epic.new");
  const historyChord = useShownChord("app.history.open");
  return (
    // The pointer crosses this line on its way to the list, so its labels
    // wait as long as the top block's.
    <TooltipProvider
      delayDuration={SIDE_STRIP_TOP_LABEL_DELAY_MS}
      skipDelayDuration={0}
    >
      <div className="shrink-0">
        <div
          data-testid="task-list-header"
          className={cn(
            SIDE_STRIP_INSET_CLASS,
            "flex h-8 shrink-0 items-center",
          )}
        >
          {/* Inset as a row's title is, so the label lines up with the names. */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 ps-2">
            <span className="truncate text-ui-sm font-semibold text-foreground/85">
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
            {inDrawer ? null : (
              <TooltipWrapper
                label={
                  historyChord === null || !shortcutHintsVisible()
                    ? "Search tasks"
                    : `Search tasks (${formatChordForDisplay(historyChord)})`
                }
                side={placement?.side ?? "bottom"}
                sideOffset={undefined}
                align={placement?.align}
              >
                <Button
                  type="button"
                  variant="muted"
                  size="icon-xs"
                  aria-label="Search tasks"
                  onClick={openHistory}
                >
                  <Search aria-hidden className="size-4" />
                </Button>
              </TooltipWrapper>
            )}
            {inDrawer ? null : <DraftsButton size="icon-xs" />}
            <TaskListViewOptions />
            {inDrawer ? (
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
            ) : null}
          </div>
        </div>
        {inDrawer ? null : (
          <Button
            type="button"
            variant="muted"
            size="sm"
            className="mx-2 w-[calc(100%-1rem)] justify-start"
            aria-label="New task"
            data-testid="task-list-new-task"
            data-layout-passive
            onClick={props.onNewTask}
          >
            <Plus aria-hidden className="size-4" />
            <span className="flex-1 text-left">New task</span>
            {newTaskChord === null ? null : (
              <ShortcutHint>
                <span aria-hidden className="text-ui-xs text-muted-foreground">
                  {formatChordForDisplay(newTaskChord)}
                </span>
              </ShortcutHint>
            )}
          </Button>
        )}
      </div>
    </TooltipProvider>
  );
}

const NEW_TASK_LABEL = "New task";
const VIEW_OPTIONS_LABEL = "View options";

/**
 * The view icon and its menu: Group by Task / Factory (default), Ownership,
 * Environment or None, then Sort by. The phone's drawer keeps the first three.
 * The icon carries a dot when a non-default grouping or sort is active.
 */
function TaskListViewOptions(): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const groupBy = useSideTabStripStore((state) => state.groupBy);
  const sortBy = useSideTabStripStore((state) => state.sortBy);
  const inDrawer = useTaskListInDrawer();
  const changed =
    groupBy !== DEFAULT_TASK_LIST_GROUP_BY ||
    sortBy !== DEFAULT_TASK_LIST_SORT_BY;
  // Whether the menu was last used with the pointer. A pick made that way
  // leaves focus where it falls as the menu goes: handed back to the icon,
  // that focus shows, and opens the icon's label over the list until focus
  // moves on. A key's pick and Escape still hand focus back. A release marks
  // it, so a press that starts on the icon and ends on an item counts too.
  const usedByPointer = useRef(false);
  return (
    <DropdownMenu>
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
            aria-label={
              changed && !inDrawer
                ? `${VIEW_OPTIONS_LABEL}, changed`
                : VIEW_OPTIONS_LABEL
            }
            data-testid="task-list-view-options"
            data-grouped={changed ? true : undefined}
            data-layout-passive
          >
            <span className="relative flex">
              <ListFilter aria-hidden className="size-4" />
              {changed ? (
                <span
                  aria-hidden
                  className="absolute -top-px -right-px size-1.5 rounded-full bg-info"
                />
              ) : null}
            </span>
          </Button>
        </TooltipWrapper>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max"
        onPointerUp={() => {
          usedByPointer.current = true;
        }}
        onKeyDown={() => {
          usedByPointer.current = false;
        }}
        onCloseAutoFocus={(event) => {
          if (usedByPointer.current) event.preventDefault();
          usedByPointer.current = false;
        }}
      >
        <DropdownMenuLabel>Group by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          aria-label="Group by"
          value={groupBy}
          onValueChange={(value) => {
            const chosen = TASK_LIST_GROUPINGS.find(
              (grouping) => grouping === value,
            );
            if (chosen !== undefined) {
              useSideTabStripStore.getState().setGroupBy(chosen);
            }
          }}
        >
          <DropdownMenuRadioItem value="kind">
            Task / Factory
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="ownership">
            Ownership
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="environment">
            Environment
          </DropdownMenuRadioItem>
          {inDrawer ? null : (
            <DropdownMenuRadioItem value="ungrouped">
              None
            </DropdownMenuRadioItem>
          )}
        </DropdownMenuRadioGroup>
        {inDrawer ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Sort by</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              aria-label="Sort by"
              value={sortBy}
              onValueChange={(value) => {
                const chosen = TASK_LIST_SORTS.find((sort) => sort === value);
                if (chosen !== undefined) {
                  useSideTabStripStore.getState().setSortBy(chosen);
                }
              }}
            >
              <DropdownMenuRadioItem value="tabs">
                Tab order
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="recent">
                Last activity
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="title">Name</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
