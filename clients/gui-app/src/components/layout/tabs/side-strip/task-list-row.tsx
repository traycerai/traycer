import type { ReactElement, ReactNode } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { panelTimeLabel } from "@/components/task-bots/task-panel/task-thread-state";
import { useCompactRelativeTime, useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import type { TaskListGroupInput } from "./task-list-grouping";
import {
  SIDE_TAB_ACTIVE_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_TITLE_CLASS,
  SIDE_TAB_TRAILING_CLASS,
} from "./side-strip-tokens";
import {
  JOIN_ON_REVEAL_CLASS,
  REVEAL_CLASS,
  SideTabAccent,
  SideTabDropIndicator,
  YIELD_TO_CLOSE_CLASS,
  type SideRowFrame,
  type SideTabRowClose,
} from "./side-tab-row";

/**
 * One open tab in the task list, as paint only. The row holds the tab element,
 * its title line, whose behaviour (activate, drag, middle-click close,
 * long-press menu) arrives through `frame`; the selected row adds its summary
 * line beside it, a control of its own whose chevron opens the task panel. A
 * press on the summary line reaches none of the tab's handlers, so it neither
 * activates nor drags the tab.
 */
export function TaskListRow(props: {
  /** The tab element's own props: role, aria, handlers, drag listeners. */
  readonly frame: SideRowFrame;
  /**
   * The whole row's: the ref that measures it as the drag's source and
   * target and anchors the panel join, and the join's attributes.
   */
  readonly shell: SideRowFrame;
  readonly row: TaskListGroupInput;
  /** The tab's name, or its rename input while it is being renamed. */
  readonly title: ReactNode;
  readonly selected: boolean;
  /** The row is a draft not yet sent, which says so in place of a time. */
  readonly draft: boolean;
  readonly needsYouCount: number;
  readonly workingCount: number;
  /** When the task's last finished turn failed; `null` while it did not. */
  readonly stoppedAt: number | null;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  /** The task's bots, leading the selected row's summary line. */
  readonly mascots: ReactNode;
  /**
   * The selected row's summary while nothing needs the person and nothing
   * runs; `null` for a row with nothing to say then.
   */
  readonly idleLine: ReactNode;
  /**
   * The selected row's summary while something runs and nothing needs the
   * person; `null` for a row with nothing to say then.
   */
  readonly workingLine: ReactNode;
  /** Replaces the trailing edge while the tab-number chord is held. */
  readonly leaderBadge: ReactNode | null;
  readonly close: SideTabRowClose | null;
  /** The tab's own colour, drawn as a bar on its leading edge. */
  readonly accentColor: string | null;
  readonly dropIndicator: "before" | "after" | null;
  /** The row is being dragged; its overlay draws it meanwhile. */
  readonly dragSource: boolean;
  /** What the row's hover card shows; mounted only while the card is open. */
  readonly card: ReactNode;
  readonly cardEnabled: boolean;
}): ReactNode {
  const { frame } = props;
  const mark = rowMark(
    props.needsYouCount,
    props.workingCount,
    props.stoppedAt,
  );
  const body = (
    <div
      {...props.shell}
      data-task-list-row={props.row.id}
      data-selected={props.selected ? true : undefined}
      className={cn(
        "group/side-tab relative flex flex-col rounded-lg select-none",
        props.selected ? SIDE_TAB_ACTIVE_CLASS : SIDE_TAB_HOVER_CLASS,
        props.dragSource && "opacity-0",
      )}
    >
      <SideTabAccent variant="expanded" color={props.accentColor} />
      <div
        {...frame}
        className={cn(
          "flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          frame.className,
        )}
      >
        {props.row.kind === "factory" ? (
          <FactoryBadge color={props.row.badgeColor} className={undefined} />
        ) : null}
        <span
          className={cn(
            SIDE_TAB_TITLE_CLASS,
            "flex min-w-0 flex-1 items-center truncate",
          )}
        >
          {props.title}
        </span>
        <RowTrailing
          leaderBadge={props.leaderBadge}
          close={props.close}
          mark={
            props.selected ? null : (
              <RowMark
                mark={mark}
                recentAt={props.row.recentAt}
                draft={props.draft}
              />
            )
          }
        />
      </div>
      {props.selected ? (
        <button
          type="button"
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 pb-1.5 text-start text-ui-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-expanded={props.panelExpanded}
          onClick={() => {
            props.onTogglePanel?.();
          }}
        >
          {props.mascots}
          <SummaryMark
            mark={mark}
            statusLine={props.row.statusLine}
            draft={props.draft}
            idleLine={props.idleLine}
            workingLine={props.workingLine}
          />
          {props.panelExpanded ? (
            <ChevronDown className="ms-auto size-3 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="ms-auto size-3 shrink-0" aria-hidden />
          )}
        </button>
      ) : null}
      <SideTabDropIndicator side={props.dropIndicator} variant="expanded" />
    </div>
  );
  // The card stays shut on a row a drag is from or over.
  const cardEnabled =
    props.cardEnabled && !props.dragSource && props.dropIndicator === null;
  return (
    <TaskRowHoverCard trigger={body} card={props.card} enabled={cardEnabled} />
  );
}

/**
 * The title line's trailing edge: the row's mark, which yields its cell to the
 * close while the row is hovered or focused, or the leader badge in its place.
 * With no mark (the selected row) the close takes room only while revealed.
 */
function RowTrailing(props: {
  readonly leaderBadge: ReactNode | null;
  readonly close: SideTabRowClose | null;
  readonly mark: ReactNode;
}): ReactNode {
  if (props.leaderBadge !== null) return props.leaderBadge;
  const { close, mark } = props;
  if (close === null) return mark;
  return (
    <span
      className={cn(
        "grid shrink-0 items-center justify-items-end",
        mark === null ? JOIN_ON_REVEAL_CLASS : SIDE_TAB_TRAILING_CLASS,
      )}
    >
      {mark === null ? null : (
        <span
          className={cn(
            "col-start-1 row-start-1 flex items-center",
            YIELD_TO_CLOSE_CLASS,
          )}
        >
          {mark}
        </span>
      )}
      <span className={cn("col-start-1 row-start-1 flex", REVEAL_CLASS)}>
        <Button
          type="button"
          size="icon-sm"
          variant="muted"
          aria-label={close.label}
          data-testid={close.testId}
          disabled={close.disabled}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            close.onClose();
          }}
          className="size-5"
        >
          <X className="size-3" />
        </Button>
      </span>
    </span>
  );
}

function TaskRowHoverCard(props: {
  readonly trigger: ReactElement;
  readonly card: ReactNode;
  readonly enabled: boolean;
}): ReactNode {
  const placement = useColumnOverlayPlacement("row");
  return (
    <HoverCard
      trigger={props.trigger}
      content={props.card}
      appearance="preview"
      semantics={{ role: "dialog", label: "Task summary" }}
      side={placement?.side ?? "right"}
      align={placement?.align ?? "start"}
      sideOffset={8}
      enabled={props.enabled}
      open={null}
      onOpenChange={null}
      testId="task-row-hover-card"
      className="w-[min(90vw,21rem)] p-0"
    />
  );
}

export function TaskListFoldMark(props: {
  readonly needsYou: boolean;
  readonly working: boolean;
}): ReactNode {
  if (props.needsYou) return <NeedsYouDot />;
  if (props.working) return <WorkingDots />;
  return null;
}

type RowMarkKind =
  | { readonly kind: "needs-you"; readonly count: number }
  | { readonly kind: "working" }
  | { readonly kind: "stopped"; readonly at: number }
  | { readonly kind: "time" };

function rowMark(
  needsYouCount: number,
  workingCount: number,
  stoppedAt: number | null,
): RowMarkKind {
  if (needsYouCount > 0) return { kind: "needs-you", count: needsYouCount };
  if (workingCount > 0) return { kind: "working" };
  if (stoppedAt !== null) return { kind: "stopped", at: stoppedAt };
  return { kind: "time" };
}

/** A row's time, drawn only once some read has said when the task moved. */
function knownTime(recentAt: number): boolean {
  return recentAt > 0;
}

function RowMark(props: {
  readonly mark: RowMarkKind;
  readonly recentAt: number;
  readonly draft: boolean;
}): ReactNode {
  if (props.mark.kind === "needs-you") return <NeedsYouDot />;
  if (props.mark.kind === "working") return <WorkingDots />;
  if (props.mark.kind === "stopped") return <StoppedDot />;
  if (props.draft) return <DraftMark />;
  if (!knownTime(props.recentAt)) return null;
  return <TaskListWhen at={props.recentAt} />;
}

function SummaryMark(props: {
  readonly mark: RowMarkKind;
  readonly statusLine: string | null;
  readonly draft: boolean;
  readonly idleLine: ReactNode;
  readonly workingLine: ReactNode;
}): ReactNode {
  if (props.statusLine !== null) {
    return (
      <>
        {props.mark.kind === "needs-you" ? <NeedsYouDot /> : null}
        {props.mark.kind === "working" ? <WorkingDots /> : null}
        {props.mark.kind === "stopped" ? <StoppedDot /> : null}
        <span className="min-w-0 truncate">{props.statusLine}</span>
      </>
    );
  }
  if (props.mark.kind === "needs-you") {
    const sentence = `${String(props.mark.count)} ${props.mark.count === 1 ? "needs" : "need"} you`;
    return (
      <>
        <NeedsYouDot />
        <span className="min-w-0 truncate text-warning-foreground">
          {sentence}
        </span>
      </>
    );
  }
  if (props.mark.kind === "working") {
    return (
      <>
        <WorkingDots />
        {props.workingLine}
      </>
    );
  }
  if (props.mark.kind === "stopped") {
    return (
      <>
        <StoppedDot />
        <StoppedLine at={props.mark.at} />
      </>
    );
  }
  if (props.draft) return <span className="min-w-0 truncate">Draft</span>;
  return props.idleLine;
}

function StoppedDot(): ReactNode {
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full bg-destructive"
    />
  );
}

/** The panel's words for a stopped bot. Its own leaf, so the clock does not repaint the row. */
function StoppedLine(props: { readonly at: number }): ReactNode {
  const now = useSampledNow();
  return (
    <span className="min-w-0 truncate text-destructive">
      {`Stopped · ${panelTimeLabel(props.at, now)}`}
    </span>
  );
}

export function NeedsYouDot(): ReactNode {
  return (
    <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
  );
}

export function WorkingDots(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant="typing"
      tone="muted"
    />
  );
}

function DraftMark(): ReactNode {
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground">draft</span>
  );
}

/** Compact age of the row. Its own leaf, so the minute clock does not repaint the row. */
function TaskListWhen(props: { readonly at: number }): ReactNode {
  const label = useCompactRelativeTime(props.at);
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
      {label}
    </span>
  );
}
