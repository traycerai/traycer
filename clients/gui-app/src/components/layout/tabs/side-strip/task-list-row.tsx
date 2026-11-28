import type { ReactElement, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { HoverCard } from "@/components/ui/hover-card";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import {
  changeFactoryContactAction,
  makeTaskAFactoryAction,
} from "@/components/task-bots/new-conversation-actions";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import type { TaskListGroupInput } from "./task-list-grouping";
import {
  SIDE_TAB_ACTIVE_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_TITLE_CLASS,
} from "./side-strip-tokens";

export function TaskListRow(props: {
  readonly row: TaskListGroupInput;
  readonly selected: boolean;
  readonly needsYouCount: number;
  readonly workingCount: number;
  readonly panelExpanded: boolean;
  readonly onOpen: () => void;
  readonly onTogglePanel: (() => void) | null;
  readonly onClose: (() => void) | null;
  /** What the row's hover card shows; mounted only while the card is open. */
  readonly card: ReactNode;
}): ReactNode {
  const mark = rowMark(props.needsYouCount, props.workingCount);
  const makeFactory = makeTaskAFactoryAction(props.row);
  const changeContact = changeFactoryContactAction(props.row);
  const body = (
    <div
      data-testid="task-list-row"
      data-task-id={props.row.id}
      data-selected={props.selected ? true : undefined}
      className={cn(
        "flex flex-col rounded-lg",
        props.selected ? SIDE_TAB_ACTIVE_CLASS : SIDE_TAB_HOVER_CLASS,
      )}
    >
      <button
        type="button"
        className="flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={props.onOpen}
      >
        {props.row.kind === "factory" ? (
          <FactoryBadge color={props.row.badgeColor} className={undefined} />
        ) : null}
        <span className={cn(SIDE_TAB_TITLE_CLASS, "min-w-0 flex-1 truncate")}>
          {props.row.title}
        </span>
        {props.selected ? null : (
          <RowMark mark={mark} recentAt={props.row.recentAt} />
        )}
      </button>
      {props.selected ? (
        <button
          type="button"
          className="flex min-w-0 items-center gap-1.5 px-2 pb-1.5 text-start text-ui-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-expanded={props.panelExpanded}
          onClick={(event) => {
            event.stopPropagation();
            props.onTogglePanel?.();
          }}
        >
          <SummaryMark
            mark={mark}
            recentAt={props.row.recentAt}
            statusLine={props.row.statusLine}
          />
          <ChevronRight className="ms-auto size-3 shrink-0" aria-hidden />
        </button>
      ) : null}
    </div>
  );
  if (
    props.onClose === null &&
    makeFactory === null &&
    changeContact === null
  ) {
    return <TaskRowHoverCard trigger={body} card={props.card} />;
  }
  return (
    <ContextMenu>
      <TaskRowHoverCard
        trigger={<ContextMenuTrigger asChild>{body}</ContextMenuTrigger>}
        card={props.card}
      />
      <ContextMenuContent>
        {makeFactory === null ? null : (
          <ContextMenuItem onSelect={makeFactory}>
            Make this task a factory
          </ContextMenuItem>
        )}
        {changeContact === null ? null : (
          <ContextMenuItem onSelect={changeContact}>
            Change contact
          </ContextMenuItem>
        )}
        {props.onClose === null ? null : (
          <ContextMenuItem onSelect={props.onClose}>Close</ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function TaskRowHoverCard(props: {
  readonly trigger: ReactElement;
  readonly card: ReactNode;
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
      enabled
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
  | { readonly kind: "working"; readonly count: number }
  | { readonly kind: "time" };

function rowMark(needsYouCount: number, workingCount: number): RowMarkKind {
  if (needsYouCount > 0) return { kind: "needs-you", count: needsYouCount };
  if (workingCount > 0) return { kind: "working", count: workingCount };
  return { kind: "time" };
}

function RowMark(props: {
  readonly mark: RowMarkKind;
  readonly recentAt: number;
}): ReactNode {
  if (props.mark.kind === "needs-you") return <NeedsYouDot />;
  if (props.mark.kind === "working") return <WorkingDots />;
  return <TaskListWhen at={props.recentAt} />;
}

function SummaryMark(props: {
  readonly mark: RowMarkKind;
  readonly recentAt: number;
  readonly statusLine: string | null;
}): ReactNode {
  if (props.statusLine !== null) {
    return (
      <>
        {props.mark.kind === "needs-you" ? <NeedsYouDot /> : null}
        {props.mark.kind === "working" ? <WorkingDots /> : null}
        <span className="min-w-0 truncate">{props.statusLine}</span>
      </>
    );
  }
  if (props.mark.kind === "needs-you") {
    const sentence =
      props.mark.count === 1
        ? "Needs you"
        : `${String(props.mark.count)} need you`;
    return (
      <>
        <NeedsYouDot />
        <span className="min-w-0 truncate">{sentence}</span>
      </>
    );
  }
  if (props.mark.kind === "working") {
    const agents = props.mark.count === 1 ? "agent" : "agents";
    return (
      <>
        <WorkingDots />
        <span className="min-w-0 truncate">
          {`Working · ${String(props.mark.count)} ${agents}`}
        </span>
      </>
    );
  }
  return (
    <span className="min-w-0 truncate">{`Replied · ${formatReplyClock(props.recentAt)}`}</span>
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

/** Compact age of the row. Its own leaf, so the minute clock does not repaint the row. */
function TaskListWhen(props: { readonly at: number }): ReactNode {
  const label = useCompactRelativeTime(props.at);
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
      {label}
    </span>
  );
}

/** Clock time of a reply. Reads the timestamp only, not the current clock. */
function formatReplyClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}
