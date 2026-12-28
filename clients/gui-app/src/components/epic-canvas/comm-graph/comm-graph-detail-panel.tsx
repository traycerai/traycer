/**
 * The canvas's ONE detail surface: a header plus a chronological list of raw
 * captured events.
 *
 * Two things open it - clicking a pair edge, and clicking an agent node - and
 * they are siblings by construction rather than by resemblance: same shell, same
 * row grammar, same markdown bodies, only the header and the event set differ.
 * Exactly one is open at a time; opening either replaces the other.
 *
 * WHAT IT CAN HONESTLY SHOW is what the host captured: A2A messages and broker
 * notices. It is not a tool-call log, nor a record of what an agent DID, and
 * must not be labelled as either - an agent's turn is full of work that never
 * reaches this record.
 */
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type UIEvent,
} from "react";
import { XIcon } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  TooltipsOnVisibleFocusContext,
  TooltipWrapper,
} from "@/components/ui/tooltip-wrapper";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphCursorForEvent,
  commGraphEventKey,
  commGraphUpperBoundIndex,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphIsShown,
  type CommGraphShownFeed,
} from "@/lib/comm-graph/comm-graph-transport";
import { CommGraphEventRow } from "@/components/epic-canvas/comm-graph/comm-graph-event-row";
import { useCommGraphPanelDetails } from "@/components/epic-canvas/comm-graph/use-comm-graph-panel-details";
import {
  COMM_GRAPH_DRAWN_ROWS_STEP,
  type CommGraphOlderPages,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-pair-history";
import { CommGraphReaderPlace } from "@/components/epic-canvas/comm-graph/comm-graph-reader-place";
import { useCommGraphCoverBar } from "@/components/epic-canvas/comm-graph/use-comm-graph-cover-bar";
import { useCommGraphPanelFocus } from "@/components/epic-canvas/comm-graph/use-comm-graph-panel-focus";
import { useIsDisplayed } from "@/components/epic-canvas/comm-graph/use-is-displayed";
import type { CommGraphAgentOpener } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import {
  pointerDragHandleAxisClassName,
  usePointerDragCommit,
} from "@/components/epic-canvas/canvas/use-pointer-drag-commit";
import {
  DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,
  MAX_COMM_GRAPH_PANEL_WIDTH_PX,
  MIN_COMM_GRAPH_PANEL_WIDTH_PX,
  useCommGraphPanelStore,
  useCommGraphPanelWidthPx,
} from "@/stores/epics/comm-graph-panel-store";
import {
  useCommGraphCursor,
  useCommGraphJumps,
} from "@/stores/epics/comm-graph-timeline-store";
import { cn } from "@/lib/utils";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";

export interface CommGraphDetailPanelProps {
  readonly title: ReactNode;
  /** Header affordances between the title and the close button. */
  readonly actions: ReactNode;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** The selected events' initial subscription history is fully present. */
  readonly initialHistoryCaughtUp: boolean;
  readonly epicId: string;
  readonly agentNames: ReadonlyMap<string, string>;
  readonly foreignEndOf: CommGraphForeignEndOf;
  /** Tells whether `events` are the ones of the position asked for yet. */
  readonly held: CommGraphShownFeed;
  readonly emptyLabel: string;
  /**
   * What stands before the oldest row, and in the place of `emptyLabel`; `null`
   * where `events` begin at the first message.
   */
  readonly olderNote: string | null;
  /** Older rows than `events` that can be read, `null` where none ever are. */
  readonly olderPages: CommGraphOlderPages | null;
  readonly canJump: (event: CommGraphEvent) => boolean;
  readonly onJump: (event: CommGraphEvent) => void;
  /** Sender-side jump to the "Sent message" card - see `CommGraphJump`. */
  readonly canJumpToSender: (event: CommGraphEvent) => boolean;
  readonly onJumpToSender: (event: CommGraphEvent) => void;
  /** Created-row jump to the child's transcript start - see `CommGraphJump`. */
  readonly canJumpToCreated: (event: CommGraphEvent) => boolean;
  readonly onJumpToCreated: (event: CommGraphEvent) => void;
  /** Opens an agent's tile with no scroll - the sender-side heading link. */
  readonly openerOf: CommGraphAgentOpener;
  readonly onClose: () => void;
}

/**
 * Which rows the panel draws: `events` from `start` up to `end`.
 *
 * One agent can own most of a long feed, and a row costs far more to draw than
 * to hold.
 */
interface DrawnRows {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly start: number;
  readonly end: number;
  /** The reader is at the bottom of the list, and `events` end there. */
  readonly isAtNewest: boolean;
  /** Whether the backlog behind `events` was in, or nothing was to come. */
  readonly settled: boolean;
  /** The person's own moves of the play position that `events` followed. */
  readonly jumps: number;
  /** Rises each time the reader is to be taken to the newest row. */
  readonly openings: number;
}

const NOTHING_DRAWN: DrawnRows = {
  events: [],
  start: 0,
  end: 0,
  isAtNewest: true,
  settled: false,
  jumps: 0,
  openings: 0,
};

function newestKey(events: ReadonlyArray<CommGraphEvent>): string | null {
  const newest = events.at(-1);
  return newest === undefined ? null : commGraphEventKey(newest);
}

/** Where `event` stands in `events`, or -1 once it has left them. */
function rowIndex(
  events: ReadonlyArray<CommGraphEvent>,
  event: CommGraphEvent,
): number {
  const index =
    commGraphUpperBoundIndex(events, commGraphCursorForEvent(event)) - 1;
  if (index < 0) return -1;
  return commGraphEventKey(events[index]) === commGraphEventKey(event)
    ? index
    : -1;
}

/**
 * The drawn rows as they stand in the changed `events`: from the first one
 * left to the last. With none left, the place in the order where they were.
 */
function drawnRowsLeft(
  held: DrawnRows,
  events: ReadonlyArray<CommGraphEvent>,
): { readonly start: number; readonly end: number } {
  const drawn = held.events.slice(held.start, held.end);
  const isLeft = (event: CommGraphEvent) => rowIndex(events, event) !== -1;
  const oldest = drawn.find(isLeft);
  const newest = drawn.findLast(isLeft);
  if (oldest !== undefined && newest !== undefined) {
    return {
      start: rowIndex(events, oldest),
      end: rowIndex(events, newest) + 1,
    };
  }
  const gone = drawn.at(0);
  const place =
    gone === undefined
      ? 0
      : commGraphUpperBoundIndex(events, commGraphCursorForEvent(gone));
  return { start: place, end: place };
}

/**
 * Those rows, and one step at most of what is new at either end of them. What
 * is new below is for a reader at the newest row alone.
 */
function withRowsAround(
  held: DrawnRows,
  left: { readonly start: number; readonly end: number },
  count: number,
): { readonly start: number; readonly end: number } {
  const end = Math.min(
    count,
    held.isAtNewest ? left.end + COMM_GRAPH_DRAWN_ROWS_STEP : left.end,
  );
  // A list too short to scroll could never ask for more, so it is filled.
  const start = Math.max(
    0,
    Math.min(
      held.start === 0 ? left.start - COMM_GRAPH_DRAWN_ROWS_STEP : left.start,
      end - COMM_GRAPH_DRAWN_ROWS_STEP,
    ),
  );
  return {
    start,
    end: Math.min(count, Math.max(end, start + COMM_GRAPH_DRAWN_ROWS_STEP)),
  };
}

/**
 * The panel opens at the newest rows once the backlog is in, and again when an
 * empty list gets its first rows. From then on the rows it draws stay drawn for
 * as long as they are held, whatever arrives or leaves around them, so the feed
 * alone never takes the reader away. What arrives below them is drawn for a
 * reader at the newest row, and for any other as they scroll towards it.
 *
 * Otherwise only the person's own move of the play position opens it again, and
 * only when the row it moved to is further from the drawn rows than one step:
 * past the newest of them, or back before the oldest.
 */
function nextDrawnRows(
  held: DrawnRows,
  events: ReadonlyArray<CommGraphEvent>,
  initialHistoryCaughtUp: boolean,
  jumps: number,
): DrawnRows {
  // An authority handoff empties the list while its new source catches up, so
  // its rows open the panel afresh. With rows held, a reconnect does not.
  const settled = initialHistoryCaughtUp || (events.length > 0 && held.settled);
  if (events === held.events && settled === held.settled) {
    return jumps === held.jumps ? held : { ...held, jumps };
  }
  const newest = {
    events,
    start: Math.max(0, events.length - COMM_GRAPH_DRAWN_ROWS_STEP),
    end: events.length,
    isAtNewest: true,
    settled,
    jumps,
    openings: held.openings,
  };
  if (!settled || events.length === 0) return newest;
  const opened = { ...newest, openings: held.openings + 1 };
  if (!held.settled || held.events.length === 0) return opened;

  const left = drawnRowsLeft(held, events);
  if (
    jumps !== held.jumps &&
    newestKey(events) !== newestKey(held.events) &&
    (left.start === left.end ||
      events.length - left.end > COMM_GRAPH_DRAWN_ROWS_STEP)
  ) {
    return opened;
  }
  return {
    ...newest,
    ...withRowsAround(held, left, events.length),
    // A new row is below the reader until they scroll to it.
    isAtNewest: held.isAtNewest && left.end === events.length,
  };
}

export function CommGraphDetailPanel(props: CommGraphDetailPanelProps) {
  const {
    actions,
    agentNames,
    ariaLabel,
    canJump,
    canJumpToCreated,
    canJumpToSender,
    emptyLabel,
    epicId,
    events,
    foreignEndOf,
    held,
    initialHistoryCaughtUp,
    olderNote,
    olderPages,
    onClose,
    onJump,
    onJumpToCreated,
    onJumpToSender,
    openerOf,
    testId,
    title,
  } = props;
  const panelWidthPx = useCommGraphPanelWidthPx();
  const eventListRef = useRef<HTMLDivElement | null>(null);
  const { closeRef, panelRef } = useCommGraphPanelFocus();
  const passRetryFocus = usePassFocusTo(closeRef);
  const buttonsRef = useRef<HTMLDivElement | null>(null);
  useCommGraphCoverBar({ panelRef, buttonsRef, closeRef });
  const widthRange = usePanelWidthRange(panelRef, closeRef);
  // A short panel (`styles/comm-graph.css`) has no room for a header above the
  // list: its title scrolls with the rows, and its buttons stand beside them.
  const [titleRef, hasHeaderTitle] = useIsDisplayed();
  const jumps = useCommGraphJumps(epicId);
  const isShown = commGraphIsShown(held, useCommGraphCursor(epicId));
  const [lastDrawn, setLastDrawn] = useState(NOTHING_DRAWN);
  // A move counts when it is made, and its rows can take longer to come. Until
  // they do, whatever changes here is the feed's doing.
  const drawn = nextDrawnRows(
    lastDrawn,
    events,
    initialHistoryCaughtUp,
    isShown ? jumps : lastDrawn.jumps,
  );
  if (drawn !== lastDrawn) setLastDrawn(drawn);
  const paneVisible = usePaneVisible();
  const selected = useTabBodySelected();
  const drawnEvents = useMemo(
    () => drawn.events.slice(drawn.start, drawn.end),
    [drawn.events, drawn.start, drawn.end],
  );
  const details = useCommGraphPanelDetails(
    drawnEvents,
    paneVisible && selected,
  );

  // One step more at each end the reader is within a view's height of.
  const drawMore = (scroll: UIEvent<HTMLDivElement>) => {
    const { clientHeight, scrollHeight, scrollTop } = scroll.currentTarget;
    const below = scrollHeight - clientHeight - scrollTop;
    const isAtNewest = below <= 1 && drawn.end === drawn.events.length;
    olderPages?.onReaderMoved({
      isAtNewest,
      isNearOldest: scrollTop <= clientHeight && drawn.start === 0,
    });
    const start =
      scrollTop > clientHeight
        ? drawn.start
        : Math.max(0, drawn.start - COMM_GRAPH_DRAWN_ROWS_STEP);
    const end =
      below > clientHeight
        ? drawn.end
        : Math.min(drawn.events.length, drawn.end + COMM_GRAPH_DRAWN_ROWS_STEP);
    if (
      start === drawn.start &&
      end === drawn.end &&
      isAtNewest === drawn.isAtNewest
    ) {
      return;
    }
    setLastDrawn({ ...drawn, start, end, isAtNewest });
  };

  // Chronology reads down the panel (oldest first), but the useful opening
  // position is its newest row.
  useLayoutEffect(() => {
    const eventList = eventListRef.current;
    if (eventList === null || drawn.openings === 0) return;
    eventList.scrollTop = eventList.scrollHeight;
  }, [drawn.openings]);

  const listTitle = hasHeaderTitle ? null : (
    <span className="flex min-w-0 items-center gap-1.5 truncate text-ui-sm font-medium text-foreground/90">
      {title}
    </span>
  );

  return (
    <aside
      ref={panelRef}
      aria-label={ariaLabel}
      data-testid={testId}
      data-comm-graph-detail-panel
      // User-adjustable width (drag the left edge), persisted across tiles and
      // drawn within two limits, which the handle reads from here: the canvas
      // keeps at least half of the tile, and the panel is never narrower than
      // half of the narrowest tile that shows the two side by side. In a
      // narrower one the panel covers the canvas and leaves the notice above it
      // in view (`styles/comm-graph.css`).
      className="relative col-start-2 row-span-full grid min-h-0 max-w-[min(50cqw,640px)] min-w-[max(17.5rem,280px)] grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] border-l border-border bg-background [container:comm-graph-panel/size] comm-graph-narrow:col-span-full comm-graph-narrow:row-span-1 comm-graph-narrow:row-start-2 comm-graph-narrow:w-auto! comm-graph-narrow:max-w-none comm-graph-narrow:min-w-0 comm-graph-narrow:border-l-0"
      style={{ width: panelWidthPx }}
    >
      {widthRange === null ? null : (
        <CommGraphPanelResizeHandle range={widthRange} closeRef={closeRef} />
      )}
      {/* In a short panel a column at the right, which the list lies beside. */}
      <header className="col-span-full flex min-w-0 items-center gap-2 border-b border-border px-3 py-2 comm-graph-panel-short:col-span-1 comm-graph-panel-short:col-start-2 comm-graph-panel-short:row-span-full comm-graph-panel-short:items-start comm-graph-panel-short:border-b-0 comm-graph-panel-short:px-1 comm-graph-panel-short:py-0">
        <span
          ref={titleRef}
          className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-ui-sm font-medium text-foreground/90 comm-graph-panel-short:hidden"
        >
          {hasHeaderTitle ? title : null}
        </span>
        {/* One action cluster, tight, so the header reads as title-then-actions
            rather than three separately-floating controls. */}
        <div
          ref={buttonsRef}
          className="flex shrink-0 items-center gap-0.5 comm-graph-panel-short:flex-col comm-graph-panel-short:gap-0"
        >
          {actions}
          {/* The focus also comes here by itself, after a click too. */}
          <TooltipsOnVisibleFocusContext value>
            <TooltipWrapper
              label="Close details"
              side="bottom"
              sideOffset={undefined}
              align={undefined}
            >
              <Button
                ref={closeRef}
                data-comm-graph-panel-close=""
                type="button"
                size="icon-xs"
                variant="muted"
                aria-label="Close details"
                onClick={onClose}
              >
                <XIcon />
              </Button>
            </TooltipWrapper>
          </TooltipsOnVisibleFocusContext>
        </div>
      </header>
      {events.length === 0 ? (
        <div
          data-testid={`${testId}-empty`}
          className="col-span-full min-h-0 overflow-y-auto px-3 py-4 text-ui-xs text-muted-foreground comm-graph-panel-short:col-span-1 comm-graph-panel-short:col-start-1 comm-graph-panel-short:row-span-full comm-graph-panel-short:row-start-1 comm-graph-panel-short:px-2.5 comm-graph-panel-short:py-1.5"
        >
          {listTitle}
          <p>{olderNote ?? emptyLabel}</p>
          <CommGraphOlderPagesControl pages={olderPages} closeRef={closeRef} />
        </div>
      ) : (
        <CommGraphReaderPlace list={eventListRef}>
          <div
            ref={eventListRef}
            data-testid={`${testId}-events`}
            // Isolated, so that no heading that stays lies over the handle.
            className="isolate col-span-full min-h-0 overflow-y-auto comm-graph-panel-short:col-span-1 comm-graph-panel-short:col-start-1 comm-graph-panel-short:row-span-full comm-graph-panel-short:row-start-1"
            onScroll={drawMore}
          >
            {listTitle === null ? null : (
              <div data-comm-graph-list-note="" className="px-2.5 pt-1.5">
                {listTitle}
              </div>
            )}
            {olderNote === null || drawn.start > 0 ? null : (
              <p
                data-comm-graph-list-note=""
                data-testid={`${testId}-older-note`}
                className="px-2.5 py-2 text-ui-xs text-muted-foreground"
              >
                {olderNote}
              </p>
            )}
            {drawn.start > 0 ? null : (
              <CommGraphOlderPagesControl
                pages={olderPages}
                closeRef={closeRef}
              />
            )}
            {details.retry === null ? null : (
              <div
                data-comm-graph-list-note=""
                role="status"
                className="flex items-center gap-2 px-2.5 py-2 text-ui-xs text-muted-foreground"
              >
                <span>Message details couldn't be loaded.</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  ref={passRetryFocus}
                  onClick={details.retry}
                >
                  Try again
                </Button>
              </div>
            )}
            {details.events.map((event) => (
              <CommGraphEventRow
                key={commGraphEventKey(event)}
                event={event}
                epicId={epicId}
                agentNames={agentNames}
                foreignEnd={foreignEndOf(event)}
                testIdPrefix="comm-graph-detail"
                canJump={canJump(event)}
                onJump={onJump}
                canJumpToSender={canJumpToSender(event)}
                onJumpToSender={onJumpToSender}
                canJumpToCreated={canJumpToCreated(event)}
                onJumpToCreated={onJumpToCreated}
                openerOf={openerOf}
              />
            ))}
          </div>
        </CommGraphReaderPlace>
      )}
    </aside>
  );
}

/**
 * Asks for older rows. One control in every state, so that the focus stays on
 * it while they are read.
 */
function CommGraphOlderPagesControl(props: {
  readonly pages: CommGraphOlderPages | null;
  readonly closeRef: RefObject<HTMLElement | null>;
}) {
  const passFocus = usePassFocusTo(props.closeRef);
  const next = props.pages?.next ?? null;
  if (next === null) return null;
  const { hasFailed, isLoading, load } = next;
  return (
    <div
      data-comm-graph-list-note=""
      role="status"
      className="flex items-center gap-2 px-2.5 py-2 text-ui-xs text-muted-foreground"
    >
      {hasFailed ? <span>Earlier messages couldn't be loaded.</span> : null}
      <Button
        ref={passFocus}
        type="button"
        size="xs"
        variant="outline"
        aria-busy={isLoading}
        aria-disabled={isLoading || undefined}
        className="aria-disabled:opacity-50"
        onClick={isLoading ? undefined : load}
      >
        {isLoading ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {hasFailed ? "Try again" : "Earlier messages"}
      </Button>
    </div>
  );
}

/**
 * A ref for a control that can go while it has the focus, which `target` then
 * takes, so that it is not lost with the control.
 */
function usePassFocusTo(target: RefObject<HTMLElement | null>) {
  return useCallback(
    (control: HTMLElement | null) => {
      if (control === null) return;
      return () => {
        if (document.activeElement !== control) return;
        queueMicrotask(() => target.current?.focus());
      };
    },
    [target],
  );
}

interface PanelDragState {
  readonly startWidth: number;
  readonly panelElement: HTMLElement;
  readonly initialStyleWidth: string;
  latestWidth: number;
}

/** The widths a panel can be drawn at, in pixels. */
interface PanelWidthRange {
  readonly min: number;
  readonly max: number;
}

/**
 * The limits the style sheet draws the panel within, or `null` where they leave
 * nothing to choose: in a tile just wide enough for it, and in a narrower one,
 * which it covers.
 */
function usePanelWidthRange(
  panelRef: RefObject<HTMLElement | null>,
  closeRef: RefObject<HTMLElement | null>,
): PanelWidthRange | null {
  const [range, setRange] = useState<PanelWidthRange | null>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const tile = panel?.parentElement ?? null;
    const close = closeRef.current;
    if (panel === null || tile === null || close === null) return;
    const read = (): void => {
      const { maxWidth, minWidth } = getComputedStyle(panel);
      const min = lengthOr(minWidth, MIN_COMM_GRAPH_PANEL_WIDTH_PX);
      const max = lengthOr(maxWidth, MAX_COMM_GRAPH_PANEL_WIDTH_PX);
      // A panel that covers the canvas has no least width.
      const isFixed = min === 0 || max - min < 1;
      setRange((current) => {
        if (isFixed) return null;
        return current?.min === min && current.max === max
          ? current
          : { min, max };
      });
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(tile);
    // Its size is in rem, as the least width is: the text size changes both.
    observer.observe(close);
    return () => observer.disconnect();
  }, [closeRef, panelRef]);
  return range;
}

/** A computed length in pixels, or `fallback` where there is no style sheet. */
function lengthOr(computed: string, fallback: number): number {
  const length = Number.parseFloat(computed);
  return Number.isNaN(length) ? fallback : length;
}

function clampTo(range: PanelWidthRange, widthPx: number): number {
  return Math.min(range.max, Math.max(range.min, widthPx));
}

const KEYBOARD_RESIZE_STEP_PX = 24;

function isDetailPanelElement(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.dataset.commGraphDetailPanel !== undefined
  );
}

/**
 * Width handle on the panel's LEFT edge, on the shared `usePointerDragCommit`
 * state machine - the same mechanics as the epic sidebar's handle with the
 * axis mirrored: the panel is docked RIGHT, so dragging left GROWS it and the
 * grow arrow key is ArrowLeft. Per-frame direct `style.width` mutation, one
 * store commit on release, double-click resets to the default width.
 */
function CommGraphPanelResizeHandle(props: {
  readonly range: PanelWidthRange;
  readonly closeRef: RefObject<HTMLElement | null>;
}) {
  const { closeRef, range } = props;
  // As drawn: the width that is set can be past either limit.
  const panelWidthPx = clampTo(range, useCommGraphPanelWidthPx());
  const setPanelWidthPx = useCommGraphPanelStore((s) => s.setPanelWidthPx);
  const dragRef = useRef<PanelDragState | null>(null);
  // It goes with the last width to choose.
  const passFocusToClose = usePassFocusTo(closeRef);

  const sliderProps = usePointerDragCommit({
    axis: "horizontal",
    onDragStart: (event) => {
      const panelElement = event.currentTarget.parentElement;
      if (!isDetailPanelElement(panelElement)) return false;
      const startWidth = panelElement.getBoundingClientRect().width;
      if (startWidth <= 0) return false;
      dragRef.current = {
        startWidth,
        panelElement,
        initialStyleWidth: panelElement.style.width,
        latestWidth: startWidth,
      };
      return true;
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current;
      if (drag === null) return;
      // Right-docked: the pointer moving LEFT (negative delta) grows the panel.
      const nextWidth = clampTo(range, drag.startWidth - deltaPx);
      drag.latestWidth = nextWidth;
      // Direct DOM mutation - zero React renders while the pointer moves.
      drag.panelElement.style.width = `${nextWidth}px`;
    },
    onDragCommit: () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      // A width that was set and is past a limit stays, unless one was chosen.
      if (drag.latestWidth === drag.startWidth) {
        drag.panelElement.style.width = drag.initialStyleWidth;
        return;
      }
      setPanelWidthPx(drag.latestWidth);
    },
    onDragCancel: () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag === null) return;
      drag.panelElement.style.width = drag.initialStyleWidth;
    },
    onReset: () => {
      setPanelWidthPx(DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX);
    },
    onKeyNudge: (nudgeDirection) => {
      // Mirrored axis: ArrowRight (direction 1) SHRINKS a right-docked panel.
      const nextWidth = clampTo(
        range,
        panelWidthPx - nudgeDirection * KEYBOARD_RESIZE_STEP_PX,
      );
      if (nextWidth !== panelWidthPx) setPanelWidthPx(nextWidth);
    },
  });

  return (
    <div
      {...sliderProps}
      ref={passFocusToClose}
      aria-valuenow={panelWidthPx}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-label="Resize details panel"
      data-testid="comm-graph-detail-resize-handle"
      className={cn(
        "absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 ring-offset-background focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
        "before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:border-l before:border-transparent before:transition-colors before:content-[''] hover:before:border-ring/50 focus-visible:before:border-ring/50",
        pointerDragHandleAxisClassName("horizontal"),
      )}
    />
  );
}
