import { useId, useState, type ReactElement, type ReactNode } from "react";
import { LayoutList, X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  HoverCard,
  type HoverCardOpenReason,
} from "@/components/ui/hover-card";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { FAILURE_TONE } from "@/components/notifications/notification-indicator-tones";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { SESSION_TAB_LABEL_CLASS } from "../header-tab-visual";
import type { TaskListGroupInput } from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { SideTabFailedChip } from "./side-tab-failed-chip";
import {
  SIDE_TAB_ACTIVE_CLASS,
  SIDE_TAB_CARD_OPEN_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_SESSION_ACTIVE_CLASS,
  SIDE_TAB_TITLE_CLASS,
  SIDE_TAB_TRAILING_CLASS,
  TASK_ROW_CONTAINER_CLASS,
} from "./side-strip-tokens";
import {
  REVEAL_CLASS,
  SideSessionMark,
  SideTabAccent,
  SideTabDropIndicator,
  YIELD_TO_CLOSE_CLASS,
  type SideRowFrame,
  type SideTabRowClose,
} from "./side-tab-row";

/**
 * One open tab in the task list, as paint only: one line, the same height
 * selected or not, so a change of selection moves no row. The row holds the
 * tab element, whose behaviour (activate, drag, middle-click close, long-press
 * menu) arrives through `frame`; the selected row says its state in short
 * words where the others draw a mark, and adds beside the tab element a
 * control of its own that shows or hides what is in the task. A press on that
 * control reaches none of the tab's handlers, so it neither activates nor
 * drags the tab.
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
  /** `null` while someone waits but the task's chats do not say how many. */
  readonly needsYouCount: number | null;
  readonly workingCount: number;
  /**
   * The task has an unread failure: the classic tab chip's reading of the
   * task (`hasUnreadNonTerminalFailure` on its indicator).
   */
  readonly failed: boolean;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  /**
   * The selected row's words while nothing needs the person and nothing
   * runs; `null` for a row with nothing to say then.
   */
  readonly idleLine: ReactNode;
  /**
   * How many agents the selected row's task runs, beside its working dots;
   * `null` for a row with no count to give.
   */
  readonly agentCount: ReactNode;
  /** Replaces the trailing edge while the tab-number chord is held. */
  readonly leaderBadge: ReactNode | null;
  readonly close: SideTabRowClose | null;
  /** The tab's own colour, drawn as a bar on its leading edge. */
  readonly accentColor: string | null;
  /**
   * Set only on the layout session's own tab (L-163): filled while active,
   * capped at rest, and lit while the other rows dim.
   */
  readonly session: "active" | "rest" | null;
  readonly dropIndicator: "before" | "after" | null;
  /**
   * The split pair a drop on this row would make, drawn in place of its
   * content while a dragged tab is over it; `null` otherwise.
   */
  readonly pairPreview: ReactNode | null;
  /** The row is being dragged; its overlay draws it meanwhile. */
  readonly dragSource: boolean;
  /** What the row's hover card shows; mounted only while the card is open. */
  readonly card: ReactNode;
  readonly cardEnabled: boolean;
}): ReactNode {
  const { frame } = props;
  const mark = rowMark(props.needsYouCount, props.workingCount, props.failed);
  const inDrawer = useTaskListInDrawer();
  const described = useRowStateDescription(mark, props.selected, inDrawer);
  const box = rowBox(inDrawer, props.selected);
  const toggle = props.selected ? props.onTogglePanel : null;
  const card = useRowCard();
  const markNode = props.selected ? (
    <SelectedRowState
      mark={mark}
      draft={props.draft}
      idleLine={props.idleLine}
      agentCount={props.agentCount}
    />
  ) : (
    <RowMark mark={mark} recentAt={props.row.recentAt} draft={props.draft} />
  );
  const body = (
    <div
      {...props.shell}
      onPointerLeave={card.clearPressShut}
      data-task-list-row={props.row.id}
      data-selected={props.selected ? true : undefined}
      className={cn(
        "group/side-tab relative flex items-center rounded-lg select-none",
        TASK_ROW_CONTAINER_CLASS,
        box.row,
        rowFill(props.selected, props.session),
        !props.selected && card.open && SIDE_TAB_CARD_OPEN_CLASS,
        props.dragSource && "opacity-0",
      )}
    >
      <RowEdgeMark session={props.session} color={props.accentColor} />
      <div
        {...frame}
        aria-describedby={described.tab}
        className={cn(
          "flex min-w-0 flex-1 items-center rounded-lg text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          box.frame,
          frame.className,
        )}
      >
        {props.pairPreview ?? (
          <>
            <RowTitle
              row={props.row}
              title={props.title}
              className={box.title}
            />
            <RowTrailing
              leaderBadge={props.leaderBadge}
              // In the drawer the close is in the card.
              close={inDrawer ? null : props.close}
              mark={
                inDrawer ? (
                  <CardOpener
                    selected={props.selected}
                    open={card.open}
                    describedBy={described.opener}
                    onOpen={card.openFromOpener}
                  >
                    {/* What the opener holds, which its own name leaves out. */}
                    <span
                      id={described.contentId}
                      className="flex items-center"
                    >
                      {markNode}
                    </span>
                  </CardOpener>
                ) : (
                  markNode
                )
              }
            />
          </>
        )}
      </div>
      {/* Outside the tab element, so it describes the control and adds
          nothing to the tab's name. */}
      {described.words}
      {toggle === null ? null : (
        <PanelToggle
          expanded={props.panelExpanded}
          inDrawer={inDrawer}
          onToggle={toggle}
        />
      )}
      <SideTabDropIndicator side={props.dropIndicator} variant="expanded" />
    </div>
  );
  // The card stays shut on a row a drag is from or over, or one just pressed.
  const cardEnabled =
    props.cardEnabled &&
    !props.dragSource &&
    props.dropIndicator === null &&
    props.pairPreview === null &&
    !card.pressShut;
  return (
    <TaskRowHoverCard
      trigger={body}
      card={props.card}
      inDrawer={inDrawer}
      enabled={cardEnabled}
      open={card.open}
      onOpenChange={card.onOpenChange}
      onClose={card.close}
    />
  );
}

/** A factory's badge, then the name, which fades at its edge as every title in the strip is cut. */
function RowTitle(props: {
  readonly row: TaskListGroupInput;
  readonly title: ReactNode;
  readonly className: string;
}): ReactNode {
  return (
    <>
      {props.row.kind === "factory" ? (
        <FactoryBadge color={props.row.badgeColor} className={undefined} />
      ) : null}
      <span
        className={cn(
          SIDE_TAB_TITLE_CLASS,
          "flex min-w-0 flex-1 items-center truncate",
          props.className,
        )}
      >
        {typeof props.title === "string" ? (
          <span className="header-tab-title-text min-w-0 flex-1">
            {props.title}
          </span>
        ) : (
          props.title
        )}
      </span>
    </>
  );
}

/** Whether a row's card is shut, opened by the pointer or focus, or opened by its opener. */
type RowCardState = "shut" | "hover" | "opener";

/**
 * A row's card. One its opener opened (a tap in the phone's drawer) stays
 * open when the pointer leaves the row: a touch ends with a mouse leave of its
 * own, which would otherwise shut the card as soon as it showed. It still
 * shuts on Escape, a press outside it, a scroll, or one of its actions.
 *
 * A press on the row shuts its card until the pointer leaves the row. The
 * card opens with no wait, so the next move of a pointer still on the row
 * would otherwise bring it back after a click, or as a drag begins.
 */
function useRowCard(): {
  readonly open: boolean;
  readonly pressShut: boolean;
  readonly openFromOpener: () => void;
  readonly onOpenChange: (open: boolean, reason: HoverCardOpenReason) => void;
  readonly close: () => void;
  readonly clearPressShut: () => void;
} {
  const [state, setState] = useState<RowCardState>("shut");
  const [pressShut, setPressShut] = useState(false);
  return {
    open: state !== "shut",
    pressShut,
    openFromOpener: () => {
      setState("opener");
    },
    onOpenChange: (open, reason) => {
      if (reason === "press") setPressShut(true);
      if (open) {
        if (state === "shut") setState("hover");
        return;
      }
      if (reason === "hover" && state === "opener") return;
      setState("shut");
    },
    close: () => {
      setState("shut");
    },
    clearPressShut: () => {
      setPressShut(false);
    },
  };
}

/**
 * The tab element's trailing edge: the row's mark, or the selected row's
 * words, which yield their cell to the close while the row is hovered or
 * focused, or the leader badge in its place.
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
        SIDE_TAB_TRAILING_CLASS,
      )}
    >
      <span
        className={cn(
          "col-start-1 row-start-1 flex items-center",
          YIELD_TO_CLOSE_CLASS,
        )}
      >
        {mark}
      </span>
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

/**
 * The row's leading edge: the tab's colour bar, or on the layout session's
 * own tab its marker, which also keeps the row lit while the others dim.
 */
function RowEdgeMark(props: {
  readonly session: "active" | "rest" | null;
  readonly color: string | null;
}): ReactNode {
  if (props.session === null) {
    return <SideTabAccent variant="expanded" color={props.color} />;
  }
  return <SideSessionMark session={props.session} tint={props.color} />;
}

/**
 * The row's fill: the layout session's solid fill while it is active, with
 * the background's text; else the selected fill, or a hover fill.
 */
function rowFill(selected: boolean, session: "active" | "rest" | null): string {
  if (session === "active") {
    return cn(SIDE_TAB_SESSION_ACTIVE_CLASS, SESSION_TAB_LABEL_CLASS);
  }
  return selected ? SIDE_TAB_ACTIVE_CLASS : SIDE_TAB_HOVER_CLASS;
}

/** A row's classes: on the row, on its frame, and on its name. */
interface RowBox {
  readonly row: string;
  readonly frame: string;
  readonly title: string;
}

const STRIP_ROW_BOX: RowBox = { row: "", frame: "h-8 gap-2 px-2", title: "" };
const DRAWER_ROW_BOX: RowBox = {
  row: "pl-2",
  frame: "min-h-8.5 gap-1.5 px-2 pt-1.5 pb-0.5",
  title: "text-ui-sm",
};
const DRAWER_SELECTED_ROW_BOX: RowBox = {
  row: "pr-1",
  frame: "min-h-8.5 gap-1.5 pl-2",
  title: "text-ui-sm",
};

/**
 * The strip's dense 32px row, or in the phone's drawer a row a finger can
 * take: a 34px line with 6px above it and 2px below, inset by the row and
 * again by its frame, or for the selected row the 34px line alone.
 */
function rowBox(inDrawer: boolean, selected: boolean): RowBox {
  if (!inDrawer) return STRIP_ROW_BOX;
  return selected ? DRAWER_SELECTED_ROW_BOX : DRAWER_ROW_BOX;
}

const DRAWER_CARD_PLACEMENT = { side: "bottom", align: "start" } as const;
/**
 * The card stays inside the drawer it opens in: the drawer's width, 82% of
 * the window and at most 24rem, less the row's 8px inset each side.
 */
const DRAWER_CARD_WIDTH_CLASS = "w-[calc(min(82vw,24rem)-1rem)]";

/**
 * The row's mark in the phone's drawer, where it opens the row's card: a
 * press on it starts none of the row's own handlers (activate, drag, the
 * long-press menu), so the name alone opens the task.
 */
function CardOpener(props: {
  readonly selected: boolean;
  readonly open: boolean;
  /** The id of the row's state words, which the mark it holds stands for. */
  readonly describedBy: string | null;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label="Show its card"
      aria-describedby={props.describedBy ?? undefined}
      aria-expanded={props.open}
      data-testid="task-list-row-card-opener"
      className={cn(
        "flex h-8.5 shrink-0 items-center justify-end rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        // The selected row's opener holds its state words, and every other
        // row's the mark alone; each is at least 34px wide so a finger can
        // take it, words or none.
        props.selected ? "min-w-8.5 px-1" : "min-w-8.5 pr-2 pl-1",
      )}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onOpen();
      }}
    >
      {props.children}
    </button>
  );
}

/**
 * The row's card. A click on anything in it closes it, so what the click
 * opens is not left under the card.
 */
function TaskRowHoverCard(props: {
  readonly trigger: ReactElement;
  readonly card: ReactNode;
  /** In the phone's drawer the card opens under its row, inside the list. */
  readonly inDrawer: boolean;
  readonly enabled: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean, reason: HoverCardOpenReason) => void;
  readonly onClose: () => void;
}): ReactNode {
  const columnPlacement = useColumnOverlayPlacement("row");
  const placement = props.inDrawer ? DRAWER_CARD_PLACEMENT : columnPlacement;
  const { onClose } = props;
  return (
    <HoverCard
      trigger={props.trigger}
      content={
        // Catches the clicks of the card's own controls as they bubble.
        <div
          role="presentation"
          className="contents"
          onClick={() => {
            onClose();
          }}
        >
          {props.card}
        </div>
      }
      appearance="preview"
      semantics={{ role: "dialog", label: "Task summary" }}
      side={placement?.side ?? "right"}
      align={placement?.align ?? "start"}
      sideOffset={8}
      enabled={props.enabled}
      open={props.open}
      onOpenChange={props.onOpenChange}
      testId="task-row-hover-card"
      className={cn(
        "p-0",
        props.inDrawer ? DRAWER_CARD_WIDTH_CLASS : "w-[min(90vw,21rem)]",
      )}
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

/**
 * The words {@link TaskListFoldMark} stands for, hidden, for the control it
 * sits beside to be described by (`id`); nothing while it shows no mark.
 */
export function TaskListFoldMarkWords(props: {
  readonly id: string;
  readonly needsYou: boolean;
  readonly working: boolean;
}): ReactNode {
  const words = markWords(
    rowMark(props.needsYou ? 1 : 0, props.working ? 1 : 0, false),
  );
  if (words === null) return null;
  return (
    <span id={props.id} hidden>
      {words}
    </span>
  );
}

type RowMarkKind =
  /** `count` is `null` while the task's chats do not say how many. */
  | { readonly kind: "needs-you"; readonly count: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "working" }
  | { readonly kind: "time" };

/** In the classic tab's order: needs you, then the Failed chip, then working, then time. */
function rowMark(
  needsYouCount: number | null,
  workingCount: number,
  failed: boolean,
): RowMarkKind {
  if (needsYouCount === null || needsYouCount > 0) {
    return { kind: "needs-you", count: needsYouCount };
  }
  if (failed) return { kind: "failed" };
  if (workingCount > 0) return { kind: "working" };
  return { kind: "time" };
}

/**
 * How a row's state is read, once. An unselected row's dot stands for words
 * kept hidden ("Needs you", "Working"), which describe the tab, or in the
 * drawer the card opener that holds the dot. On the desktop the selected
 * row's words and the Failed chip's text are in the tab's name already. In
 * the drawer they are inside the card opener, whose own name ("Show its
 * card") leaves them out, so the opener is described by what it holds
 * (`contentId`): the selected row's words, or the chip.
 */
function useRowStateDescription(
  mark: RowMarkKind,
  selected: boolean,
  inDrawer: boolean,
): {
  readonly words: ReactNode;
  readonly tab: string | undefined;
  readonly opener: string | null;
  readonly contentId: string;
} {
  const id = useId();
  const contentId = useId();
  const words = selected ? null : markWords(mark);
  const hidden =
    words === null ? null : (
      <span id={id} hidden>
        {words}
      </span>
    );
  if (!inDrawer) {
    return {
      words: hidden,
      tab: words === null ? undefined : id,
      opener: null,
      contentId,
    };
  }
  return {
    words: hidden,
    tab: undefined,
    opener: openerDescribedBy({
      selected,
      mark,
      wordsId: words === null ? null : id,
      contentId,
    }),
    contentId,
  };
}

/** What describes the drawer's card opener: its own content where that says the state, else the dot's words. */
function openerDescribedBy(input: {
  readonly selected: boolean;
  readonly mark: RowMarkKind;
  readonly wordsId: string | null;
  readonly contentId: string;
}): string | null {
  if (input.selected || input.mark.kind === "failed") return input.contentId;
  return input.wordsId;
}

/**
 * What a row's dot stands for, in words: "Needs you" or "Working"; `null`
 * for a mark that says itself (the Failed chip's text) or says nothing.
 */
function markWords(mark: RowMarkKind): string | null {
  if (mark.kind === "needs-you") return NEEDS_YOU_WORDS;
  if (mark.kind === "working") return WORKING_WORDS;
  return null;
}

/** A dot's words: what a screen reader hears for it. */
const NEEDS_YOU_WORDS = "Needs you";
const WORKING_WORDS = "Working";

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
  if (props.mark.kind === "failed") return <SideTabFailedChip />;
  if (props.mark.kind === "working") return <WorkingDots />;
  if (props.draft) return <DraftMark />;
  if (!knownTime(props.recentAt)) return null;
  return <TaskListWhen at={props.recentAt} />;
}

/**
 * The selected row's state in short words, at its trailing edge: who waits on
 * the person, the Failed chip, how many agents run, or the idle line.
 */
function SelectedRowState(props: {
  readonly mark: RowMarkKind;
  readonly draft: boolean;
  readonly idleLine: ReactNode;
  readonly agentCount: ReactNode;
}): ReactNode {
  if (props.mark.kind === "needs-you") {
    const { count } = props.mark;
    return (
      <span className="flex items-center gap-1.5 text-ui-xs whitespace-nowrap text-warning-foreground">
        <NeedsYouDot />
        {count === null
          ? NEEDS_YOU_WORDS
          : `${String(count)} ${count === 1 ? "needs" : "need"} you`}
      </span>
    );
  }
  if (props.mark.kind === "failed") return <SideTabFailedChip />;
  if (props.mark.kind === "working") {
    return (
      <span className="flex items-center gap-1.5 text-ui-xs whitespace-nowrap text-muted-foreground">
        <WorkingDots />
        {props.agentCount}
      </span>
    );
  }
  if (props.draft) return <DraftMark />;
  return (
    <span className="text-ui-xs whitespace-nowrap text-muted-foreground">
      {props.idleLine}
    </span>
  );
}

/**
 * Shows or hides what is in the selected task, beside its tab element: dim
 * while the panel is shut, lit on its own fill while it is open. In the phone's
 * drawer it is 30px, so it stays inside the row's 34px line, at the row's own
 * edge.
 */
function PanelToggle(props: {
  readonly expanded: boolean;
  readonly inDrawer: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const label = props.expanded
    ? "Hide what's in this task"
    : "Show what's in this task";
  return (
    <span
      className={cn("flex shrink-0 items-center", !props.inDrawer && "pe-1.25")}
    >
      <TooltipWrapper
        label={label}
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          size="icon-sm"
          variant="muted"
          aria-label={label}
          aria-expanded={props.expanded}
          data-testid="task-row-panel-toggle"
          onClick={props.onToggle}
          className={props.inDrawer ? "size-7.5" : "size-5.5"}
        >
          <LayoutList className="size-3.5" aria-hidden />
        </Button>
      </TooltipWrapper>
    </span>
  );
}

/** The classic failure icon, as a chat that failed shows it. */
export function FailedIcon(): ReactNode {
  const { Icon, className } = FAILURE_TONE;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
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
