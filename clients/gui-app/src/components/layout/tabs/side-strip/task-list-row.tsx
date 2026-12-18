import { useStore } from "zustand";
import { pendingTasks, type PendingTask } from "@/stores/home/pending-task";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { LayoutList, Users, X } from "lucide-react";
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
import {
  nameFloorFor,
  useMarksFit,
  useNameFloor,
  type MarksSlack,
} from "@/components/task-bots/task-panel/marks-fit";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { SESSION_TAB_LABEL_CLASS } from "../header-tab-visual";
import type { TaskListGroupInput } from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { SideTabMeter, type SideTabLiveAgents } from "./agent-meter";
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
import { UnreadWord } from "./unread-word";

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
  /** A bot in the task sent the person a message they have not read: the name is bold. */
  readonly unread: boolean;
  /**
   * Draws the people icon after the name: a team's task or one shared with
   * the person, where no environment heading says so.
   */
  readonly peopleMark: boolean;
  /** `null` while someone waits but the task's chats do not say how many. */
  readonly needsYouCount: number | null;
  /** The task's live agents by tier, which its meter draws. */
  readonly agents: SideTabLiveAgents;
  /**
   * Reads whether anything in the task shows an unread failure and draws
   * with it: the row's marks sit inside what it returns.
   */
  readonly withFailed: (draw: (failed: number) => ReactNode) => ReactNode;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  /**
   * The selected row's words while it shows no mark; `null` for a row with
   * nothing to say then.
   */
  readonly idleLine: ReactNode;
  /** Replaces the trailing edge while the tab-number chord is held. */
  readonly leaderBadge: ReactNode | null;
  readonly close: SideTabRowClose | null;
  /** The tab's colours, drawn as a bar on its leading edge. */
  readonly colors: readonly string[];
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
  const inDrawer = useTaskListInDrawer();
  // What the drawer's card opener holds, which its own name leaves out.
  const contentId = useId();
  const box = rowBox(inDrawer, props.selected);
  const toggle = props.selected ? props.onTogglePanel : null;
  const card = useRowCard();
  // The least width the marks hold, which the cell around them keeps;
  // `null` while no label shows, when the marks keep their own width.
  const [marksMin, setMarksMin] = useState<number | null>(null);
  const markNode = props.withFailed((failed) => (
    <RowState
      onMarksMin={setMarksMin}
      named={typeof props.title === "string"}
      contentId={contentId}
      selected={props.selected}
      agents={props.agents}
      needsYouCount={props.needsYouCount}
      failed={failed}
      recentAt={props.row.recentAt}
      draftId={props.draft ? props.row.id : null}
      idleLine={props.idleLine}
    />
  ));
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
      <RowEdgeMark session={props.session} colors={props.colors} />
      <div
        {...frame}
        className={cn(
          "flex min-w-0 flex-1 items-center rounded-lg text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          box.frame,
          frame.className,
        )}
      >
        {props.pairPreview ?? (
          <>
            <RowTitle
              draft={props.draft}
              unread={props.unread}
              row={props.row}
              title={props.title}
              peopleMark={props.peopleMark}
              className={box.title}
            />
            <RowTrailing
              marksMin={marksMin}
              leaderBadge={props.leaderBadge}
              // In the drawer the close is in the card.
              close={inDrawer ? null : props.close}
              mark={
                inDrawer ? (
                  <CardOpener
                    selected={props.selected}
                    marksMin={marksMin}
                    open={card.open}
                    describedBy={contentId}
                    onOpen={card.openFromOpener}
                  >
                    {markNode}
                  </CardOpener>
                ) : (
                  markNode
                )
              }
            />
          </>
        )}
      </div>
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

/**
 * A factory's badge, then the name, which fades at its edge as every title in
 * the strip is cut, and the people icon after it.
 */
function RowTitle(props: {
  readonly draft: boolean;
  readonly unread: boolean;
  readonly row: TaskListGroupInput;
  readonly title: ReactNode;
  readonly peopleMark: boolean;
  readonly className: string;
}): ReactNode {
  // The name's own text, whose full width the floor is read from: the outer
  // span is only ever as wide as the row lets it be.
  const ref = useRef<HTMLSpanElement | null>(null);
  // The name keeps a readable floor beside the marks, which fold to their
  // glyphs before it gives any of it up; a rename input keeps none.
  const slotRef = useRef<HTMLSpanElement | null>(null);
  const draft = props.draft && typeof props.title === "string";
  const floor = useNameFloor(
    ref,
    typeof props.title === "string" ? props.title : "",
    draft ? slotRef : null,
  );
  const kept = floor !== null && typeof props.title === "string";
  const measuredStyle = kept
    ? ({
        "--task-name-floor": String(floor) + "px",
        "--task-name-shrink": NAME_FLOOR_SHRINK,
      } as CSSProperties)
    : undefined;
  // The icon is inside the name's box and its floor, so a row with it is no
  // wider than one without: at its floor the name shows a little less text,
  // and the icon never pushes the marks out of a narrow row.
  const peopleMark = props.peopleMark && typeof props.title === "string";
  return (
    <>
      {props.row.kind === "factory" ? (
        <FactoryBadge color={props.row.badgeColor} className={undefined} />
      ) : null}
      <span
        ref={slotRef}
        data-testid="task-list-row-name"
        style={draft ? DRAFT_NAME_STYLE : measuredStyle}
        className={cn(
          SIDE_TAB_TITLE_CLASS,
          "flex min-w-0 flex-1 items-center truncate",
          (draft || kept) && NAME_FLOOR_CLASS,
          props.unread && "font-semibold",
          props.className,
        )}
      >
        {typeof props.title === "string" ? (
          <span className="header-tab-title-text min-w-0 flex-1">
            {/* As wide as the text alone, whatever room the name is given:
                the floor and the room the name gives up are read from it. */}
            <span ref={ref} data-task-row-name-text className="inline-block">
              {props.title}
            </span>
            {props.unread ? <UnreadWord /> : null}
          </span>
        ) : (
          props.title
        )}
        {peopleMark ? (
          <Users
            aria-hidden
            data-testid="task-list-row-people"
            className="ms-1.5 size-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
      </span>
    </>
  );
}

/**
 * The name's floor as its flex basis (`--task-name-floor`), which it gives up
 * only after the marks beside it have shrunk to their least width: its share
 * of any shrinking is a thousandth of theirs, so while they can still fold,
 * they fold. Where the line holds neither the floor nor the marks' least
 * width (the selected row of a 192px list, with the meter and both labels),
 * the name narrows rather than the meter being cut. `grow` restates
 * `flex-1`'s, which a basis beside it must not drop.
 */
const NAME_FLOOR_CLASS =
  "grow basis-[var(--task-name-floor,0%)] shrink-(--task-name-shrink)";
const NAME_FLOOR_SHRINK = "0.001";
const DRAFT_NAME_STYLE = {
  "--task-name-shrink": NAME_FLOOR_SHRINK,
} as CSSProperties;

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
  /** The marks' least width, or `null` for a mark that keeps its own. */
  readonly marksMin: number | null;
  readonly leaderBadge: ReactNode | null;
  readonly close: SideTabRowClose | null;
  readonly mark: ReactNode;
}): ReactNode {
  if (props.leaderBadge !== null) return props.leaderBadge;
  const { close, mark, marksMin } = props;
  if (close === null) return mark;
  return (
    <span
      className={cn(
        "grid grid-cols-[minmax(0,auto)] items-center justify-items-stretch",
        // Marks with a label narrow down to their least width, so the labels
        // fold; any other mark keeps its own width.
        marksMin === null ? "shrink-0" : "min-w-0",
        SIDE_TAB_TRAILING_CLASS,
      )}
      style={marksMin === null ? undefined : { minWidth: marksMin }}
    >
      <span
        className={cn(
          "col-start-1 row-start-1 flex min-w-0 items-center justify-end",
          YIELD_TO_CLOSE_CLASS,
        )}
      >
        {mark}
      </span>
      <span
        className={cn("col-start-1 row-start-1 flex justify-end", REVEAL_CLASS)}
      >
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
  readonly colors: readonly string[];
}): ReactNode {
  if (props.session === null) {
    return <SideTabAccent variant="expanded" colors={props.colors} />;
  }
  return (
    <SideSessionMark
      session={props.session}
      tint={props.colors.at(0) ?? null}
    />
  );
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
  /** The marks' least width, or `null` for a mark that keeps its own. */
  readonly marksMin: number | null;
  readonly open: boolean;
  /** The id of what it holds: the row's marks or the selected row's words. */
  readonly describedBy: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label="Show its card"
      aria-describedby={props.describedBy}
      aria-expanded={props.open}
      data-testid="task-list-row-card-opener"
      className={cn(
        "flex h-8.5 items-center justify-end rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        props.marksMin === null ? "shrink-0" : "min-w-0",
        // The selected row's opener holds its state words, and every other
        // row's the mark alone; each is at least 34px wide so a finger can
        // take it, words or none.
        props.selected ? "min-w-8.5 px-1" : "min-w-8.5 pr-2 pl-1",
      )}
      // Its padding beside the marks' least width, and never under 34px.
      style={
        props.marksMin === null
          ? undefined
          : {
              minWidth: `max(2.125rem, calc(${String(props.marksMin)}px + ${props.selected ? "0.5rem" : "0.75rem"}))`,
            }
      }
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
  const words = foldMarkWords(props.needsYou, props.working);
  if (words === null) return null;
  return (
    <span id={props.id} hidden>
      {words}
    </span>
  );
}

/** What a section's fold mark stands for: "Needs you", else "Working". */
function foldMarkWords(needsYou: boolean, working: boolean): string | null {
  if (needsYou) return NEEDS_YOU_WORDS;
  if (working) return WORKING_WORDS;
  return null;
}

/** A dot's words: what a screen reader hears for it. */
const NEEDS_YOU_WORDS = "Needs you";
const WORKING_WORDS = "Working";

/** A row's time, drawn only once some read has said when the task moved. */
function knownTime(recentAt: number): boolean {
  return recentAt > 0;
}

/** The meter mounts only with a live agent to draw; a floor has one too. */
function hasLiveAgents(agents: SideTabLiveAgents): boolean {
  return agents.turn + agents.background > 0;
}

/**
 * What a row's Needs you ping draws: how many conversations wait, `null` in
 * it while someone waits but the task's chats do not say how many; `null`
 * while nothing waits on the person.
 */
function needsYouPingOf(
  count: number | null,
): { readonly count: number | null } | null {
  if (count !== null && count <= 0) return null;
  return { count };
}

/** A Needs you ping's words: "3 need you", or "Needs you" with no count. */
function needsYouPingWords(count: number | null): string {
  if (count === null) return NEEDS_YOU_WORDS;
  return `${String(count)} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * A row's trailing state: its marks (the agent meter, the Needs you label,
 * the Failed label, together), or with none of them its time, or "draft";
 * the selected row says its idle words in place of the time.
 */
function RowState(props: {
  /** Told the marks' least width, or `null` while no label shows. */
  readonly onMarksMin: (width: number | null) => void;
  /** The name shows its text, not its rename input. */
  readonly named: boolean;
  /** The id the drawer's card opener is described by. */
  readonly contentId: string;
  readonly selected: boolean;
  readonly agents: SideTabLiveAgents;
  readonly needsYouCount: number | null;
  /** How many failed; `0` for none. */
  readonly failed: number;
  readonly recentAt: number;
  readonly draftId: string | null;
  readonly idleLine: ReactNode;
}): ReactNode {
  const needsYou = needsYouPingOf(props.needsYouCount);
  if (hasLiveAgents(props.agents) || needsYou !== null || props.failed > 0) {
    return (
      <TaskRowMarks
        onMarksMin={props.onMarksMin}
        named={props.named}
        id={props.contentId}
        agents={props.agents}
        needsYou={needsYou}
        failed={props.failed}
      />
    );
  }
  if (props.selected && props.draftId === null) {
    return (
      <span
        id={props.contentId}
        className="text-ui-xs whitespace-nowrap text-muted-foreground"
      >
        {props.idleLine}
      </span>
    );
  }
  // A draft or a time says nothing more about the task: the drawer's opener
  // is described by an empty target rather than an id nothing holds.
  const empty = <span id={props.contentId} hidden />;
  if (props.draftId !== null) {
    return (
      <>
        <DraftMark draftId={props.draftId} />
        {empty}
      </>
    );
  }
  if (!knownTime(props.recentAt)) return empty;
  return (
    <>
      <TaskListWhen at={props.recentAt} />
      {empty}
    </>
  );
}

/**
 * A task's marks, left to right: the old task list's agent meter (a filled,
 * breathing dot per agent in a turn, a hollow one per agent in the
 * background, at most four, then "+N"), then the amber Needs you ping, then
 * the red Failed ping, each a count. Any of them shows beside the others.
 *
 * The meter is never cut and the pings never fold, so the marks get no
 * narrower than all of them. The meter keeps its own name ("2 running, 1
 * background"), each ping its words ("3 need you", "1 failed").
 */
function TaskRowMarks(props: {
  readonly onMarksMin: (width: number | null) => void;
  /**
   * The name shows its text: a rename swaps it for an input and back, and
   * the marks then watch the name drawn now.
   */
  readonly named: boolean;
  readonly id: string;
  readonly agents: SideTabLiveAgents;
  readonly needsYou: { readonly count: number | null } | null;
  readonly failed: number;
}): ReactNode {
  const { agents, needsYou, failed } = props;
  const meter = hasLiveAgents(agents);
  const labels = needsYou !== null || failed > 0;
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const leadRef = useRef<HTMLSpanElement | null>(null);
  const contentKey = [
    String(meter),
    String(agents.turn),
    String(agents.background),
    agents.coverage,
    needsYou === null ? "" : String(needsYou.count),
    String(failed),
    String(props.named),
  ].join("\n");
  const { fit, minWidth } = useMarksFit(
    {
      boxRef,
      measureRef,
      leadRef: meter ? leadRef : null,
      slack: NAME_SLACK,
    },
    contentKey,
  );
  const least = labels ? minWidth : null;
  const { onMarksMin } = props;
  useLayoutEffect(() => {
    onMarksMin(least);
    return () => {
      onMarksMin(null);
    };
  }, [least, onMarksMin]);
  return (
    <span
      ref={boxRef}
      id={props.id}
      data-testid="task-row-marks"
      data-marks-fit={labels ? fit : undefined}
      className={cn(
        "relative flex items-center justify-end gap-1.5 text-ui-xs",
        labels ? "min-w-0 overflow-hidden" : "shrink-0",
      )}
      style={labels && minWidth !== null ? { minWidth } : undefined}
    >
      {meter ? (
        <span ref={leadRef} className="flex shrink-0">
          <SideTabMeter agents={agents} attention={null} size="row" />
        </span>
      ) : null}
      {needsYou === null ? null : (
        <CountPing
          tone="needs-you"
          count={needsYou.count}
          words={needsYouPingWords(needsYou.count)}
          testId="task-row-needs-you-ping"
        />
      )}
      {failed > 0 ? (
        <CountPing
          tone="failed"
          count={failed}
          words={`${String(failed)} failed`}
          testId="task-row-failed-ping"
        />
      ) : null}
      {labels ? (
        <LabelsMeasure
          measureRef={measureRef}
          needsYou={needsYou}
          failed={failed}
        />
      ) : null}
    </span>
  );
}

/**
 * The room the row's name gives up for its marks: its width above its floor.
 * Folded marks take only their glyphs' width and leave the rest to the name,
 * so whether they would fit in full is their width plus this.
 */
const NAME_SLACK: MarksSlack = {
  observed: (box) => {
    const parts = rowNameOf(box);
    return parts === null ? [] : [parts.name, parts.text];
  },
  read: (box) => {
    const parts = rowNameOf(box);
    if (parts === null) return 0;
    return (
      parts.name.getBoundingClientRect().width -
      nameFloorFor(parts.text.scrollWidth)
    );
  },
};

/**
 * The row's name around the marks' `box`, and its text; `null` while the
 * name is its rename input.
 */
function rowNameOf(
  box: HTMLElement,
): { readonly name: HTMLElement; readonly text: HTMLElement } | null {
  const name =
    box
      .closest("[data-task-list-row]")
      ?.querySelector<HTMLElement>('[data-testid="task-list-row-name"]') ??
    null;
  const text =
    name?.querySelector<HTMLElement>("[data-task-row-name-text]") ?? null;
  return name === null || text === null ? null : { name, text };
}

/**
 * The labels drawn in full and as glyphs, out of sight and one line each, so
 * their widths can be read; the second line repeats the first, as the
 * marks' rule has no time here to drop. Never read out and never pressed.
 */
function LabelsMeasure(props: {
  readonly measureRef: RefObject<HTMLSpanElement | null>;
  readonly needsYou: { readonly count: number | null } | null;
  readonly failed: number;
}): ReactNode {
  const { measureRef, needsYou, failed } = props;
  // Pings never fold: each line is the same pings, so the marks always fit.
  const line = (): ReactNode => (
    <span className="flex w-max items-center gap-1.5 whitespace-nowrap">
      {needsYou === null ? null : (
        <PingFace tone="needs-you" count={needsYou.count} />
      )}
      {failed > 0 ? <PingFace tone="failed" count={failed} /> : null}
    </span>
  );
  return (
    <span
      ref={measureRef}
      aria-hidden
      inert
      // No width of its own and clipped, so its lines (each its own full
      // width) add nothing to the marks' scrollable width.
      className="pointer-events-none invisible absolute top-0 left-0 -z-10 flex w-0 flex-col overflow-hidden"
    >
      {line()}
      {line()}
      {line()}
    </span>
  );
}

/**
 * Shows or hides what is in the selected task, beside its tab element, where
 * the task draws no column of its own (a narrow window and the phone's
 * drawer): dim while the panel is shut, lit on its own fill while it is open.
 * In the phone's drawer it is 30px, so it stays inside the row's 34px line, at
 * the row's own edge.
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

/** A ping's tone: amber for what needs the person, red for what failed. */
type PingTone = "needs-you" | "failed";

const PING_TONE_CLASS: Record<PingTone, string> = {
  "needs-you": "bg-warning text-black",
  failed: "bg-destructive text-destructive-foreground",
};

/**
 * A count drawn as a notification ping: a small rounded pill with the number,
 * in the tone of what it counts. With no count it is the pill alone. Seen only:
 * a screen reader hears its words.
 */
function PingFace(props: {
  readonly tone: PingTone;
  readonly count: number | null;
}): ReactNode {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-overline leading-4 font-semibold tabular-nums",
        props.count === null && "h-2 min-w-2 px-0",
        PING_TONE_CLASS[props.tone],
      )}
    >
      {props.count === null ? null : formatPingCount(props.count)}
    </span>
  );
}

/** Two digits at most, so the pill stays a ping: "9+" past that. */
function formatPingCount(count: number): string {
  return count > 9 ? "9+" : String(count);
}

/**
 * A task row's count ping, with its words ("3 need you", "1 failed") as its
 * tooltip and for a screen reader.
 */
function CountPing(props: {
  readonly tone: PingTone;
  readonly count: number | null;
  readonly words: string;
  readonly testId: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.words}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        data-testid={props.testId}
        data-ping-count={props.count ?? undefined}
        className="flex shrink-0 items-center"
      >
        <PingFace tone={props.tone} count={props.count} />
        <span className="sr-only">{props.words}</span>
      </span>
    </TooltipWrapper>
  );
}

/** The classic failure icon, as a chat that failed shows it. */
export function FailedIcon(): ReactNode {
  const { Icon, className } = FAILURE_TONE;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}

/**
 * The Needs you label: the amber dot and its words, folded to the dot with
 * the words kept for a screen reader, and what is asked, when it is known,
 * for a screen reader alone. A surface that names what is asked gives the
 * label its tooltip.
 */
export function NeedsYouLabel({
  words,
  ask,
  glyph,
  testId,
  ...trigger
}: {
  /** "Needs you", or a count's words ("2 need you"). */
  readonly words: string;
  readonly ask: string | null;
  readonly glyph: boolean;
  readonly testId: string;
} & Omit<ComponentPropsWithRef<"span">, "children" | "className">): ReactNode {
  return (
    <span
      // A tooltip around the label makes it its trigger: its handlers and ref land here.
      {...trigger}
      data-testid={testId}
      data-glyph={glyph ? true : undefined}
      className="flex shrink-0 items-center gap-1 whitespace-nowrap text-warning-foreground"
    >
      <NeedsYouDot />
      <span className={glyph ? "sr-only" : undefined}>{words}</span>
      {ask === null ? null : <span className="sr-only">{`: ${ask}`}</span>}
    </span>
  );
}

/** The Failed chip, or folded to the failure icon with its word kept unseen. */
export function FailedMark(props: {
  readonly glyph: boolean;
  readonly glyphTestId: string;
}): ReactNode {
  if (!props.glyph) {
    return (
      <span className="flex shrink-0">
        <SideTabFailedChip />
      </span>
    );
  }
  return (
    <span data-testid={props.glyphTestId} className="flex shrink-0">
      <FailedIcon />
      <span className="sr-only">Failed</span>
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

function PendingMark({ task }: { readonly task: PendingTask }): ReactNode {
  const failed = useStore(task.view, (view) => view?.failed);
  return failed ? (
    <span className="shrink-0 text-ui-xs text-destructive">unsent</span>
  ) : (
    <span className="shrink-0 text-ui-xs text-muted-foreground">sending</span>
  );
}

function DraftMark({ draftId }: { readonly draftId: string }): ReactNode {
  const task = useStore(pendingTasks, (tasks) => tasks.get(draftId));
  if (task !== undefined) return <PendingMark task={task} />;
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
