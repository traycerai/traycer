import { useStore } from "zustand";
import { pendingTasks, type PendingTask } from "@/stores/home/pending-task";
import {
  useId,
  useState,
  type ComponentPropsWithRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { LayoutList, Pin, Users, X } from "lucide-react";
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
import { SideTabMeter, type SideTabLiveAgents } from "./agent-meter";
import { TaskCountPings } from "./count-ping";
import { SideTabFailedChip } from "./side-tab-failed-chip";
import {
  SELECTED_NAME_CLASS,
  SIDE_TAB_CARD_OPEN_CLASS,
  SIDE_TAB_SESSION_ACTIVE_CLASS,
  SIDE_TAB_TITLE_CLASS,
  TASK_ROW_CONTAINER_CLASS,
  sideTabNameToneClass,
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
import type { TaskFailures } from "./task-failures";
import { UnreadWord } from "./unread-word";
import { useTouchPress } from "./use-touch-press";
import {
  LIST_ROW_HOVER_CLASS,
  LIST_ROW_SELECTED_CLASS,
} from "@/components/ui/list-row";
import { NeedsYouDot } from "@/components/needs-you-dot";
import { MessageSquareQuestionMark } from "@/components/notifications/message-square-question-mark";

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
export interface TaskListRowPin {
  /** Accessible button label, e.g. "Unpin <title> from top". */
  readonly label: string;
  /** Tooltip shown on hover/focus of the pin button. */
  readonly tooltip: string;
  readonly pending: boolean;
  readonly unavailable: boolean;
  readonly onUnpin: () => void;
}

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
  /** Trailing clickable unpin control when the row sits in its section's pinned slice; `null` otherwise. */
  readonly pin: TaskListRowPin | null;
  /** The row is a draft not yet sent, which says so in place of a time. */
  readonly draft: boolean;
  /**
   * A bot in the task sent the person a message they have not read: the name
   * is bold; read, the name is muted at rest. `null` for a tab that is not a
   * task's (Settings, History, a draft), whose name keeps the row's tone.
   */
  readonly unread: boolean | null;
  /**
   * Draws the people icon after the name: a team's task or one shared with
   * the person, where no environment heading says so.
   */
  readonly peopleMark: boolean;
  /** How many conversations wait on the person; `0` for none. */
  readonly needsYouCount: number;
  /** The task's live agents by tier, which its meter draws. */
  readonly agents: SideTabLiveAgents;
  /**
   * Reads whether anything in the task shows an unread failure and draws
   * with it: the row's marks sit inside what it returns.
   */
  readonly withFailed: (
    draw: (failed: TaskFailures | null) => ReactNode,
  ) => ReactNode;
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
  /**
   * The row itself moves with a sortable drag (a pinned reorder), drawn in
   * place rather than by an overlay, so its name is at full strength.
   */
  readonly lifted: boolean;
  /**
   * What the row's hover card shows, given the row's one failure reading, so
   * the card and the pills always agree; mounted only while the card is open.
   */
  readonly card: (failed: TaskFailures | null) => ReactNode;
  readonly cardEnabled: boolean;
}): ReactNode {
  const { frame } = props;
  const inDrawer = useTaskListInDrawer();
  // What the drawer's card opener holds, which its own name leaves out.
  const contentId = useId();
  const box = rowBox(inDrawer, props.selected);
  const toggle = props.selected ? props.onTogglePanel : null;
  const card = useRowCard();
  const touchPress = useTouchPress(props.shell);
  const bodyFor = (failed: TaskFailures | null): ReactElement => {
    const markNode = (
      <RowState
        contentId={contentId}
        selected={props.selected}
        agents={props.agents}
        needsYouCount={props.needsYouCount}
        failed={failed}
        recentAt={props.row.recentAt}
        draftId={props.draft ? props.row.id : null}
        idleLine={props.idleLine}
      />
    );
    return (
      <div
        {...props.shell}
        {...touchPress}
        onPointerLeave={card.clearPressShut}
        data-task-list-row={props.row.id}
        data-pinned={props.pin !== null ? true : undefined}
        data-selected={props.selected ? true : undefined}
        data-card-open={card.open}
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
            // A size container: the name's floor is a share of its width.
            "@container flex min-w-0 flex-1 items-center rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-ring",
            box.frame,
            hasPills(props.needsYouCount, failed) && "gap-1",
            frame.className,
          )}
        >
          {props.pairPreview ?? (
            <>
              <RowTitle
                unread={nameReadStateOf(props.unread, props.row, props.draft)}
                selected={props.selected}
                // A row whose card is open keeps its hover fill, and its name
                // keeps the hover's strength with it.
                fullStrength={props.selected || card.open || props.lifted}
                needsYou={props.needsYouCount > 0}
                row={props.row}
                title={props.title}
                pinned={props.pin !== null}
                peopleMark={props.peopleMark}
                className={box.title}
              />
              <RowTrailing
                leaderBadge={props.leaderBadge}
                // In the drawer the close is in the card.
                close={inDrawer ? null : props.close}
                pin={props.pin}
                meter={
                  hasLiveAgents(props.agents) ? (
                    <SideTabMeter
                      agents={props.agents}
                      attention={null}
                      size="row"
                    />
                  ) : null
                }
                // A live task with no pill says its state by the meter alone.
                markShown={
                  !hasLiveAgents(props.agents) ||
                  hasPills(props.needsYouCount, failed)
                }
                mark={
                  inDrawer ? (
                    <CardOpener
                      selected={props.selected}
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
  };
  // The card stays shut on a row a drag is from or over, or one just pressed.
  const cardEnabled =
    props.cardEnabled &&
    !props.dragSource &&
    props.dropIndicator === null &&
    props.pairPreview === null &&
    !card.pressShut;
  // One failure reading for the pills and the card alike.
  return props.withFailed((failed) => (
    <TaskRowHoverCard
      trigger={bodyFor(failed)}
      card={props.card(failed)}
      inDrawer={inDrawer}
      enabled={cardEnabled}
      open={card.open}
      onOpenChange={card.onOpenChange}
      onClose={card.close}
    />
  ));
}

/**
 * The row's name read state. A draft waits on nothing, so it rests in the read
 * tone; a factory is not a read task, so only an unread signal on it draws (its
 * name in bold).
 */
function nameReadStateOf(
  unread: boolean | null,
  row: TaskListGroupInput,
  draft: boolean,
): boolean | null {
  if (unread === true) return true;
  if (draft) return false;
  return row.kind === "factory" ? null : unread;
}

/**
 * A factory's badge, then the name, cut with an ellipsis as every title in the
 * strip is, and the people icon after it.
 */
function RowTitle(props: {
  readonly unread: boolean | null;
  readonly selected: boolean;
  /** Something in the task waits on the person: the name is medium weight. */
  readonly needsYou: boolean;
  /** A read name at full strength, not muted at rest. */
  readonly fullStrength: boolean;
  readonly row: TaskListGroupInput;
  readonly title: ReactNode;
  readonly pinned: boolean;
  readonly peopleMark: boolean;
  readonly className: string;
}): ReactNode {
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
        data-testid="task-list-row-name"
        className={cn(
          SIDE_TAB_TITLE_CLASS,
          (props.selected || props.needsYou) && SELECTED_NAME_CLASS,
          // Its basis is its floor, 4rem or a narrow row's 30%: short of
          // room the meter gives way first, then the name narrows, so the
          // pills and the close never overlap.
          "@container/name flex min-w-0 grow basis-[min(4rem,30cqw)] items-center truncate",
          props.unread !== null &&
            sideTabNameToneClass(
              props.unread,
              props.fullStrength || props.needsYou,
            ),
          props.className,
        )}
      >
        {props.pinned ? <span className="sr-only">Pinned, </span> : null}
        {typeof props.title === "string" ? (
          <span className="header-tab-title-text min-w-0 flex-1">
            {/* The name in its own element, apart from the unread word. */}
            <span data-task-row-name-text>{props.title}</span>
            {props.unread ? <UnreadWord /> : null}
          </span>
        ) : (
          props.title
        )}
        {peopleMark ? (
          <Users
            aria-hidden
            data-testid="task-list-row-people"
            // Squeezed below 2.5rem, the name keeps its room for its text.
            className="ms-1.5 size-3.5 shrink-0 text-muted-foreground @max-[2.5rem]/name:hidden"
          />
        ) : null}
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
 * The tab element's trailing edge: the agent meter, then the row's mark (its
 * pills or a time), which yield to the close
 * while the row is hovered or focused, or the leader badge in their place.
 * The close lies over the cell's end and takes no room of its own.
 *
 * Short of room the cell gives way before the name does (a thousand times
 * its share), and only down to what its mark holds: the meter's column clips
 * from its leading edge to nothing, the mark's never shrinks. So the pills
 * and the close stay whole, and only then does the name narrow.
 */
function RowTrailing(props: {
  readonly leaderBadge: ReactNode | null;
  readonly close: SideTabRowClose | null;
  readonly pin: TaskListRowPin | null;
  /** The agent meter; `null` with no live agent. */
  readonly meter: ReactNode;
  /** The mark draws something beside the meter: pills, words or a time. */
  readonly markShown: boolean;
  readonly mark: ReactNode;
}): ReactNode {
  if (props.leaderBadge !== null) return props.leaderBadge;
  const { close, pin, meter, markShown, mark } = props;
  const statusAndClose = (
    <RowStatusAndClose
      close={close}
      meter={meter}
      markShown={markShown}
      mark={mark}
    />
  );
  if (pin === null) return statusAndClose;
  return (
    <span className="flex shrink-1000 items-center gap-0.5">
      {statusAndClose}
      <RowPinButton pin={pin} />
    </span>
  );
}

function RowStatusAndClose(props: {
  readonly close: SideTabRowClose | null;
  readonly meter: ReactNode;
  readonly markShown: boolean;
  readonly mark: ReactNode;
}): ReactNode {
  const { close, meter, markShown, mark } = props;
  if (close === null && meter === null) return mark;
  const yields = close !== null && YIELD_TO_CLOSE_CLASS;
  return (
    <span
      className={cn(
        "relative grid h-5 shrink-1000 grid-cols-[minmax(0,max-content)_auto] items-center justify-end",
        meter !== null && markShown && "gap-x-1.5",
        // Room for the close where nothing else holds it.
        close !== null && !markShown && "min-w-5",
      )}
    >
      {meter === null ? null : (
        <span
          className={cn(
            "col-start-1 row-start-1 flex min-w-0 justify-end overflow-hidden",
            yields,
          )}
        >
          <span className="flex shrink-0">{meter}</span>
        </span>
      )}
      <span
        className={cn(
          "col-start-2 row-start-1 flex items-center justify-end",
          close !== null && markShown && "min-w-4",
          yields,
        )}
      >
        {mark}
      </span>
      {close === null ? null : <RowCloseButton close={close} />}
    </span>
  );
}

function RowCloseButton(props: { readonly close: SideTabRowClose }): ReactNode {
  const { close } = props;
  return (
    <span
      className={cn(
        "absolute inset-y-0 right-0 flex items-center",
        REVEAL_CLASS,
      )}
    >
      <TooltipWrapper
        label={close.tooltip ?? close.label}
        side="right"
        sideOffset={4}
        align="center"
      >
        <Button
          type="button"
          size="icon-sm"
          variant="muted"
          aria-label={close.label}
          data-testid={close.testId}
          disabled={close.disabled}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.stopPropagation();
            }
          }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            close.onClose();
          }}
          className="size-5"
        >
          <X className="size-3" />
        </Button>
      </TooltipWrapper>
    </span>
  );
}

/**
 * Right-side clickable unpin button for a pinned sidebar row, matching History's
 * pin toggle. Stays anchored at the trailing edge so revealing the hover close
 * button beside it never shifts the pin under the pointer.
 */
function RowPinButton(props: { readonly pin: TaskListRowPin }): ReactNode {
  const { pin } = props;
  return (
    <TooltipWrapper
      label={pin.tooltip}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        aria-label={pin.label}
        aria-pressed
        aria-disabled={pin.unavailable || undefined}
        data-testid="task-list-row-pin"
        disabled={pin.pending}
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.stopPropagation();
          }
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (pin.unavailable) return;
          pin.onUnpin();
        }}
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-sm outline-none transition-[color,background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-wait",
          pin.unavailable
            ? "cursor-default text-muted-foreground opacity-40"
            : "cursor-pointer text-muted-foreground hover:bg-foreground/10 hover:text-foreground active:press-scrim",
        )}
      >
        {pin.pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="dots"
            tone="muted"
          />
        ) : (
          <Pin className="size-3 fill-current" aria-hidden />
        )}
      </button>
    </TooltipWrapper>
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
  return selected ? LIST_ROW_SELECTED_CLASS : LIST_ROW_HOVER_CLASS;
}

/** A row's classes: on the row, on its frame, and on its name. */
interface RowBox {
  readonly row: string;
  readonly frame: string;
  readonly title: string;
}

const STRIP_ROW_BOX: RowBox = { row: "", frame: "h-8.5 gap-2 px-2", title: "" };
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
 * The strip's dense 34px row, or in the phone's drawer a row a finger can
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
        "flex h-8.5 shrink-0 items-center justify-end rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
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

/** The row draws a pill, Needs you or Failed. */
function hasPills(needsYouCount: number, failed: TaskFailures | null): boolean {
  return needsYouCount > 0 || failed !== null;
}

/** The meter mounts only with a live agent to draw; a floor has one too. */
function hasLiveAgents(agents: SideTabLiveAgents): boolean {
  return agents.turn + agents.background > 0;
}

/**
 * A row's trailing state: its marks (the agent meter, the Needs you ping,
 * the Failed ping, together), or with none of them its time, or "draft".
 * The selected row shows the same time, and describes itself by its idle
 * words.
 */
function RowState(props: {
  /** The id the drawer's card opener is described by. */
  readonly contentId: string;
  readonly selected: boolean;
  /** The task's live agents: the meter draws them, and no time shows beside it. */
  readonly agents: SideTabLiveAgents;
  readonly needsYouCount: number;
  readonly failed: TaskFailures | null;
  readonly recentAt: number;
  readonly draftId: string | null;
  readonly idleLine: ReactNode;
}): ReactNode {
  const { failed, needsYouCount } = props;
  if (hasPills(needsYouCount, failed)) {
    return (
      <TaskRowMarks
        id={props.contentId}
        needsYouCount={needsYouCount}
        failed={failed}
      />
    );
  }
  // The meter beside it says what a live task does.
  if (hasLiveAgents(props.agents)) return <span id={props.contentId} hidden />;
  // The words behind the time, for the drawer's opener: a row with none is
  // described by an empty target rather than an id nothing holds.
  const words = (
    <span id={props.contentId} hidden>
      {props.selected && props.draftId === null ? props.idleLine : null}
    </span>
  );
  if (props.draftId !== null) {
    return (
      <>
        <DraftMark draftId={props.draftId} />
        {words}
      </>
    );
  }
  if (!knownTime(props.recentAt)) return words;
  return (
    <>
      <TaskListWhen at={props.recentAt} />
      {words}
    </>
  );
}

/**
 * A task's pills at the row's trailing edge: the amber Needs you pill, then
 * the red Failed pill, either beside the other. They never shrink, and give
 * their place to the close while the row is hovered. Each keeps its words
 * ("3 need you", "Failed").
 */
function TaskRowMarks(props: {
  readonly id: string;
  readonly needsYouCount: number;
  readonly failed: TaskFailures | null;
}): ReactNode {
  const { needsYouCount, failed } = props;
  return (
    <span
      id={props.id}
      data-testid="task-row-marks"
      className="flex shrink-0 items-center justify-end gap-1.5 text-ui-xs"
    >
      <TaskCountPings
        needsYou={
          needsYouCount > 0 ? { count: needsYouCount, counted: true } : null
        }
        failed={failed}
        dotOnly={false}
        testIdPrefix="task-row"
      />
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
  const label = props.expanded ? "Hide task panel" : "Show task panel";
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
      {glyph ? (
        <MessageSquareQuestionMark className="size-3.5" />
      ) : (
        <NeedsYouDot />
      )}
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
