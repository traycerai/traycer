import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { use, useId, useState, type ReactNode } from "react";
import { NeedsYouDot } from "@/components/layout/tabs/side-strip/task-list-row";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { useEpicShown } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import { ShowWorkersContext } from "./panel-worker-context";
import { needsYouAsk } from "./task-thread-state";
import { ListNamedByPanelHeaderContext } from "./task-rail-context";
import type { RowDragSource } from "./use-task-panel-chat-drag";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/**
 * A list's own heading, which steps aside where the panel's header already
 * says the same (`ListNamedByPanelHeaderContext`).
 */
export function PanelListHeading(props: {
  readonly label: string;
  readonly count: number | null;
  readonly add: ReactNode;
}): ReactNode {
  if (use(ListNamedByPanelHeaderContext)) return null;
  return (
    <PanelGroupHeading
      label={props.label}
      count={props.count}
      add={null}
      end={props.add}
    />
  );
}

/**
 * A section's uppercase label and its count, with the section's add button
 * right after the count and any other controls at the far end. A zero is
 * not a count while the task's records have not answered.
 */
export function PanelGroupHeading(props: {
  readonly lead?: ReactNode;
  readonly label: string;
  readonly count: number | null;
  readonly add: ReactNode;
  readonly end: ReactNode;
}): ReactNode {
  const shown = useEpicShown();
  const count = props.count === 0 && !shown ? null : props.count;
  return (
    <div className="flex min-h-7 items-center gap-1.5 px-2 pt-2.5 pb-1 text-ui-xs tracking-wider text-muted-foreground uppercase">
      {props.lead ?? null}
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
  readonly disabled?: boolean;
  readonly label: string;
  /** Called with the button, for an action that returns focus to it later. */
  readonly onClick: (button: HTMLButtonElement) => void;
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
        disabled={props.disabled}
        size={phone ? "icon-sm-touch" : "icon-xs"}
        aria-label={props.label}
        onClick={(event) => {
          event.stopPropagation();
          props.onClick(event.currentTarget);
        }}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  );
}

/**
 * Keep the row button mounted when the label changes. Ignore open requests
 * without a label so a later update cannot show a tooltip after pointer exit.
 */
export function PanelRowTooltip(props: {
  readonly label: ReactNode;
  readonly describe: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { label } = props;
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  if (label === null && open) setOpen(false);
  // Radix appends the open tooltip to the button's descriptions. Supply the
  // same reason while closed so it is always announced exactly once.
  const describe = props.describe && label !== null && !open;
  return (
    <>
      <TooltipWrapper
        aria-describedby={describe ? descriptionId : undefined}
        label={<>{label}</>}
        side="top"
        sideOffset={undefined}
        align="start"
        open={label !== null && open}
        onOpenChange={(next) => {
          setOpen(next && label !== null);
        }}
      >
        {props.children}
      </TooltipWrapper>
      {describe ? (
        <span hidden id={descriptionId}>
          {label}
        </span>
      ) : null}
    </>
  );
}

/** A row-wide button owns the reason when it covers the dot. */
export function PanelNeedsYouDot(props: {
  readonly reason: NeedsYouReason;
}): ReactNode {
  const workers = use(ShowWorkersContext);
  const label = `Needs you: ${needsYouAsk(props.reason, useBuyingOffer())}`;
  const dot = (
    <span data-testid="thread-needs-you-glyph" className="flex shrink-0">
      <NeedsYouDot />
      {workers ? null : <span className="sr-only">Needs you</span>}
    </span>
  );
  if (workers) return dot;
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {dot}
    </TooltipWrapper>
  );
}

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
  readonly drag: RowDragSource | null;
}): ReactNode {
  const { drag } = props;
  const row = (
    <button
      ref={drag === null ? undefined : drag.setNodeRef}
      onPointerDown={drag === null ? undefined : drag.onPointerDown}
      onTouchStart={drag === null ? undefined : drag.onTouchStart}
      onTouchMove={drag === null ? undefined : drag.onTouchMove}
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
 * What a list says, directly under its heading, while it has no rows: what
 * the list holds, and the action that adds to it when there is one. Until the
 * task's records answer, it cannot say the list is empty, so it draws rows on
 * their way instead. A list with no `text` says nothing once its records
 * answer: its heading's count is enough.
 */
export function PanelEmpty(props: {
  readonly text: string | null;
  readonly action: ReactNode;
}): ReactNode {
  const shown = useEpicShown();
  if (!shown) return <PanelLoadingRows />;
  if (props.text === null) return null;
  return (
    <div className="flex flex-col items-start gap-2 px-2 py-3">
      <p className="text-ui-xs text-muted-foreground">{props.text}</p>
      {props.action}
    </div>
  );
}

// The shell owns the deadline and Retry. An attempt still running behind
// a failed session keeps the loading rows until it too has an answer.
export function OpeningList(props: {
  readonly list: "bots" | "artifacts";
  readonly children: ReactNode;
}): ReactNode {
  const session = use(EpicSessionPresentationContext);
  // A task that is still being looked for is on its way, as a successor is.
  if (
    session?.kind !== "failed" ||
    session.successorPending ||
    session.unserved === "looking"
  )
    return props.children;
  return <PanelListFailure list={props.list} />;
}

export function PanelListFailure(props: {
  readonly list: "bots" | "artifacts";
}) {
  return (
    <p role="status" className="px-2 py-1 text-ui-xs text-muted-foreground">
      {props.list === "bots"
        ? "Couldn’t load all bots."
        : "Couldn’t load artifacts."}
    </p>
  );
}

const LOADING_ROWS = ["first", "second", "third"] as const;

export function PanelLoadingRows(): ReactNode {
  return (
    <div aria-busy="true" className="flex flex-col gap-1 px-2 py-1.5">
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
