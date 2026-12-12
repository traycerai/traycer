import { createContext, use, type ReactNode } from "react";
import { NeedsYouDot } from "@/components/layout/tabs/side-strip/task-list-row";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicSnapshotLoaded } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import type { TaskPanelChatDrag } from "./use-task-panel-chat-drag";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/**
 * Whether a list is drawn under a header that already names it and carries
 * its count and add control: the desktop column's panel header does, the
 * phone drawer's tab row does not.
 */
export const ListNamedByPanelHeaderContext = createContext(false);

/**
 * A list's own heading, which steps aside where the panel's header already
 * says the same (`ListNamedByPanelHeaderContext`).
 */
export function PanelListHeading(props: {
  readonly label: string;
  readonly count: number;
  readonly add: ReactNode;
}): ReactNode {
  if (use(ListNamedByPanelHeaderContext)) return null;
  return (
    <PanelGroupHeading
      label={props.label}
      count={props.count}
      add={props.add}
      end={null}
    />
  );
}

/**
 * A section's uppercase label and its count, with the section's add button
 * right after the count and any other controls at the far end. A zero is
 * not a count while the task's records have not answered.
 */
export function PanelGroupHeading(props: {
  readonly label: string;
  readonly count: number | null;
  readonly add: ReactNode;
  readonly end: ReactNode;
}): ReactNode {
  const loaded = useEpicSnapshotLoaded();
  const count = props.count === 0 && !loaded ? null : props.count;
  return (
    <div className="flex min-h-7 items-center gap-1.5 px-2 pt-2.5 pb-1 text-ui-xs tracking-wider text-muted-foreground uppercase">
      <span className="truncate">{props.label}</span>
      {count === null ? null : (
        <span className="tracking-normal normal-case tabular-nums">
          {String(count)}
        </span>
      )}
      {props.add === null ? null : (
        <span className="-my-1 flex shrink-0 tracking-normal normal-case">
          {props.add}
        </span>
      )}
      {props.end === null ? null : (
        <span className="-my-1 ms-auto flex shrink-0 items-center gap-0.5 tracking-normal normal-case">
          {props.end}
        </span>
      )}
    </div>
  );
}

/**
 * A small icon control, for a heading's plus and a row's hover actions; in
 * the phone's layout (its drawer and the task list's card) a finger-sized
 * one.
 */
export function PanelIconButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const phone = useIsMobileViewport();
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size={phone ? "icon-sm-touch" : "icon-xs"}
        aria-label={props.label}
        onClick={(event) => {
          event.stopPropagation();
          props.onClick();
        }}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  );
}

/** A thread row's needs-you dot, which names itself on hover. */
export function PanelNeedsYouDot(): ReactNode {
  return (
    <TooltipWrapper
      label="Needs you"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="flex shrink-0">
        <NeedsYouDot />
      </span>
    </TooltipWrapper>
  );
}

/** A two-line list row: lead, title over a quieter line, and a right column. */
export function PanelRow(props: {
  readonly lead: ReactNode;
  readonly title: ReactNode;
  readonly bold: boolean;
  readonly subtitle: ReactNode;
  /**
   * How much of the subtitle shows: two lines, or all of it where a row says
   * in full what a hover would say elsewhere (the phone's drawer).
   */
  readonly subtitleLines: "two" | "all";
  /**
   * A notice the row's hover and keyboard focus show, for a mark whose reason
   * does not fit its line; `null` for none. Where there is no hover (the
   * phone's drawer) the row says it in its subtitle instead.
   */
  readonly notice: string | null;
  readonly right: ReactNode;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly testId: string | undefined;
  /** The node a tile's "Reveal in Sidebar" names this row by, if any. */
  readonly nodeId: string | null;
  /** The row as a drag source, for a bot's or a thread's row. */
  readonly drag: TaskPanelChatDrag | null;
}): ReactNode {
  const { drag } = props;
  const row = (
    <button
      ref={drag === null ? undefined : drag.setNodeRef}
      onPointerDown={drag === null ? undefined : drag.onPointerDown}
      type="button"
      data-testid={props.testId}
      data-sidebar-node-id={props.nodeId ?? undefined}
      className={cn(
        "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
        SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
        props.active && "bg-foreground/6",
        drag?.cursorClass,
        drag?.isDragging === true && "opacity-60",
      )}
      onClick={props.onClick}
    >
      {props.lead === null ? null : (
        <span className="mt-0.5 flex shrink-0 text-muted-foreground">
          {props.lead}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "min-w-0 truncate text-ui-sm text-foreground",
            props.bold && "font-semibold",
          )}
        >
          {props.title}
        </span>
        {props.subtitle === null ? null : (
          <span
            className={cn(
              "min-w-0 text-ui-xs break-words text-muted-foreground",
              props.subtitleLines === "two" && "line-clamp-2",
            )}
          >
            {props.subtitle}
          </span>
        )}
      </span>
      {props.right === null ? null : (
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground tabular-nums">
          {props.right}
        </span>
      )}
    </button>
  );
  if (props.notice === null) return row;
  return (
    <TooltipWrapper
      label={props.notice}
      side="right"
      sideOffset={undefined}
      align="start"
    >
      {row}
    </TooltipWrapper>
  );
}

/**
 * The panel's last line, under the shown tab. A list with no rows says what it
 * holds under its own heading (`PanelEmpty`), so the footer steps aside while
 * one shows.
 */
export function PanelFooter(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <p className="shrink-0 border-t border-border/60 px-3.5 py-2.5 text-ui-xs text-muted-foreground group-has-[[data-panel-empty]]/task-panel:hidden">
      {props.children}
    </p>
  );
}

/**
 * What a list says, directly under its heading, while it has no rows: what
 * the list holds, and the action that adds to it when there is one. Until the
 * task's records answer, it cannot say the list is empty, so it draws rows on
 * their way instead. Either way it marks itself so the panel's footer, which
 * explains a list that has rows, steps aside while it shows. A list with no
 * `text` says nothing once its records answer: its heading's count is enough.
 */
export function PanelEmpty(props: {
  readonly text: string | null;
  readonly action: ReactNode;
}): ReactNode {
  const loaded = useEpicSnapshotLoaded();
  if (!loaded) return <PanelLoadingRows />;
  if (props.text === null) return null;
  return (
    <div
      className="flex flex-col items-start gap-2 px-2 py-3"
      data-panel-empty=""
    >
      <p className="text-ui-xs text-muted-foreground">{props.text}</p>
      {props.action}
    </div>
  );
}

const LOADING_ROWS = ["first", "second", "third"] as const;

function PanelLoadingRows(): ReactNode {
  return (
    <div
      aria-busy="true"
      className="flex flex-col gap-1 px-2 py-1.5"
      data-panel-empty=""
    >
      <span className="sr-only">Loading</span>
      {LOADING_ROWS.map((row) => (
        <div key={row} className="flex items-center gap-2.5 py-1.5">
          <Skeleton className="size-5 shrink-0 rounded-md" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3 w-2/3 rounded" />
            <Skeleton className="h-2.5 w-1/3 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}
