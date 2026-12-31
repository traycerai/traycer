import { useRef, type ReactNode } from "react";
import { Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { returnToMenuRow } from "@/components/ui/menu-row-control-keys";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { setTaskTitleAction } from "@/lib/layout/arrangement-gestures";
import type { TaskTitleActionId } from "@/lib/layout/layout-arrangement";
import { useArrangementValue } from "@/lib/layout-overrides";
import { TASK_TITLE_ACTIONS } from "@/lib/layout/task-title-actions";
import { cn } from "@/lib/utils";

/**
 * Where one of the task's actions is drawn: a row of the task's menu, the same
 * row with the pin that shows it beside the title (or at the bottom of the
 * collapsed strip), or the icon button itself.
 */
export type TaskActionSurface =
  | "menu"
  | "pinnable-menu"
  | "title"
  | "collapsed";

interface TaskActionControlProps {
  readonly id: TaskTitleActionId;
  readonly menuTestId: string;
  readonly disabled: boolean;
  /** What the menu's row counts at its end; 0 draws nothing. */
  readonly count: number;
  readonly onSelect: () => void;
}

/** One of the task's actions, drawn for `surface` with the same name, icon, state and press. */
export function TaskActionControl(
  props: TaskActionControlProps & { readonly surface: TaskActionSurface },
): ReactNode {
  const { surface, ...action } = props;
  switch (surface) {
    case "menu":
      return (
        <DropdownMenuItem
          data-testid={action.menuTestId}
          disabled={action.disabled}
          onSelect={action.onSelect}
        >
          <TaskActionRowContents id={action.id} count={action.count} />
        </DropdownMenuItem>
      );
    case "pinnable-menu":
      return <PinnableTaskActionRow {...action} />;
    case "title":
    case "collapsed":
      return <TaskActionButton {...action} surface={surface} />;
  }
}

function TaskActionRowContents(props: {
  readonly id: TaskTitleActionId;
  readonly count: number;
}): ReactNode {
  const { label, icon: Icon } = TASK_TITLE_ACTIONS[props.id];
  return (
    <>
      <Icon />
      {label}
      {props.count > 0 ? (
        <DropdownMenuShortcut>{props.count}</DropdownMenuShortcut>
      ) : null}
    </>
  );
}

/**
 * The pin is a control of its own beside the row, not inside it, so pressing it
 * neither runs the action nor closes the menu.
 */
function PinnableTaskActionRow(props: TaskActionControlProps): ReactNode {
  const { id, disabled, onSelect } = props;
  const { label } = TASK_TITLE_ACTIONS[id];
  const pinned = useArrangementValue("taskTitleActions").includes(id);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const pinRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div className="flex items-center rounded-md focus-within:bg-accent focus-within:text-accent-foreground group-not-has-[:focus]/dropdown-menu-content:has-[button:hover]:bg-accent group-not-has-[:focus]/dropdown-menu-content:has-[button:hover]:text-accent-foreground">
      <DropdownMenuItem
        ref={rowRef}
        data-testid={props.menuTestId}
        // Not `disabled`, which the menu's keys skip: the pin is reached from
        // this row, and it works whatever the action can do now.
        aria-disabled={disabled || undefined}
        className="min-w-0 flex-1"
        onKeyDown={(event) => {
          if (event.key !== "ArrowRight") return;
          event.preventDefault();
          pinRef.current?.focus();
        }}
        onSelect={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          onSelect();
        }}
      >
        <TaskActionRowContents id={id} count={props.count} />
      </DropdownMenuItem>
      <TooltipWrapper
        label={pinned ? "Hide from the title row" : "Show next to the title"}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          ref={pinRef}
          type="button"
          tabIndex={-1}
          aria-pressed={pinned}
          aria-label={`Show ${label} next to the title`}
          data-testid={`task-title-pin-${id}`}
          className={cn(
            "mr-0.5 flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-foreground/8 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:size-9",
            pinned
              ? "text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
          onKeyDown={(event) => {
            returnToMenuRow(event, rowRef.current);
          }}
          // As the menu does under the pointer on its own rows: the row the
          // keys were on is let go, so one row is lit at a time.
          onPointerEnter={(event) => {
            event.currentTarget
              .closest<HTMLElement>("[role='menu']")
              ?.focus({ preventScroll: true });
          }}
          onClick={() => {
            setTaskTitleAction(id, !pinned);
          }}
        >
          <Pin className={cn("size-3.5", pinned && "fill-current")} />
        </button>
      </TooltipWrapper>
    </div>
  );
}

function TaskActionButton(
  props: TaskActionControlProps & { readonly surface: "title" | "collapsed" },
): ReactNode {
  const { id, disabled, onSelect, surface } = props;
  const { label, icon: Icon } = TASK_TITLE_ACTIONS[id];
  const besideColumn = useColumnOverlayPlacement("foot");
  const tooltipSide =
    surface === "collapsed" ? (besideColumn?.side ?? "right") : "bottom";
  return (
    <TooltipWrapper
      label={label}
      side={tooltipSide}
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label={label}
        aria-haspopup={
          id === "workerOffice" || id === "botsDepth" ? undefined : "dialog"
        }
        // Not `disabled`, which would keep the name from showing.
        aria-disabled={disabled || undefined}
        data-testid={`task-title-action-${id}`}
        className="aria-disabled:opacity-50"
        onClick={
          disabled
            ? undefined
            : (event) => {
                // WebKit pointer clicks do not focus buttons; focus before
                // opening a dialog so closing it returns focus here.
                event.currentTarget.focus();
                onSelect();
              }
        }
      >
        <Icon />
      </Button>
    </TooltipWrapper>
  );
}
