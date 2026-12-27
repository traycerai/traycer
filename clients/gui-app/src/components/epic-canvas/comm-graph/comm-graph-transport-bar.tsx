/**
 * The media-player transport docked under the graph: play/pause, speed, and a
 * scrubber whose track carries one marker per place in time with a message.
 *
 * IT HAS THE ONLY CONTROLS OF THE CURSOR. It reads the position and dispatches
 * what is pressed; the tick and all else that moves it are the tile's
 * (`use-comm-graph-playback.ts`). The cursor is in a store per epic, so the graph
 * still remembers where it was left when the tile is closed and reopened.
 *
 * THE TRACK IS THE HELD PART OF THE LOG. Markers are the messages themselves,
 * not buckets, not a sample. Crowding IS the information: a burst of traffic
 * should look like a burst, which is also why the axis they sit on measures
 * REPLAY time rather than wall time (see `comm-graph-transport.ts`): an idle
 * hour that playback crosses in one step no longer takes half the bar away from
 * the exchanges either side of it. An end with more messages beyond it has a
 * mark of its own.
 *
 * LIVE IS THE RIGHT EDGE, not a mode. `cursor === null` puts the playhead at the
 * end of everything held and lets new rows extend the track under it;
 * scrubbing back sets a cursor and detaches; scrubbing (or playing) to the end
 * re-attaches, unless newer messages exist beyond it. There is no separate
 * "live" rendering path that could disagree with the replayed one.
 *
 * SEEKING HAS A KEYBOARD PATH, and not only for accessibility: pointer seeking
 * needs a laid-out track (`getBoundingClientRect`), which jsdom does not
 * provide, so the arrow-key path is also the one an integrated test can drive
 * against the real store. All the positional math lives in
 * `lib/comm-graph/comm-graph-transport.ts` where it can be tested on numbers.
 */
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  ChevronFirstIcon,
  ChevronLastIcon,
  PauseIcon,
  PlayIcon,
  RadioIcon,
} from "lucide-react";
import { cn, formatSingleLine } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { LivePulse } from "@/components/ui/live-pulse";
import { markdownToPlainText } from "@/lib/markdown/markdown-to-plain-text";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import {
  commGraphCursorIndex,
  commGraphMarkerIndexNearFraction,
  commGraphIsLogEmpty,
  commGraphMoveToFraction,
  commGraphPlayheadFraction,
  commGraphTransportMarkers,
  commGraphTransportTrack,
  type CommGraphHeldRows,
  type CommGraphTransportMarker,
  type CommGraphTransportTrack,
} from "@/lib/comm-graph/comm-graph-transport";
import { COMM_GRAPH_PLAYBACK_SPEEDS } from "@/stores/epics/comm-graph-timeline-store";
import {
  useCommGraphTransport,
  type CommGraphTransport,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";

const MARKER_PREVIEW_MAX_CHARS = 120;

/**
 * How far from a tick the pointer may be and still be on it, in pixels. A tick
 * is one pixel wide, which nobody can hold a pointer on; this is the reach the
 * per-tick tooltips never had, and it is small enough that the gap between two
 * separate ticks still reads as a gap.
 */
const MARKER_HOVER_REACH_PX = 4;

/**
 * How long the pointer rests on the track before the first label appears. The
 * app's own tooltip delay (`TooltipProvider`'s default), spelled again here
 * because the label below is opened by the track and not by Radix's hover, so
 * nothing else would apply it. Paid once per visit to the track: after it, the
 * label follows the pointer from tick to tick with no further wait, which is
 * what Radix's skip-delay gave the per-tick tooltips.
 */
const MARKER_HOVER_DELAY_MS = 500;

/**
 * Marker titles, by the row they describe.
 *
 * A title is a markdown parse and a single-line format. It is built when a
 * tick is first HOVERED and never before: the track draws one tick per row, so
 * building titles at render parsed every message in the epic to label ticks
 * nobody had pointed at. The text is a pure function of a row and a row never
 * changes, so it is kept for as long as the row is reachable, and a tick
 * hovered twice is parsed once. A `WeakMap` rather than a bounded cache because
 * the key IS the lifetime: rows the log has dropped take their titles with
 * them.
 */
const markerTitles = new WeakMap<CommGraphEvent, string>();

export interface CommGraphTransportBarProps {
  readonly epicId: string;
  /**
   * EVERY held row, not the as-of prefix: the track spans them all, and the
   * playhead moves across it. Handing this the projection would shrink the
   * track every time the user scrubbed back.
   */
  readonly held: CommGraphHeldFeed;
}

/** What the bar draws, and what a place on it means. */
interface CommGraphBar extends CommGraphHeldRows {
  /** `null` without a message held. */
  readonly track: CommGraphTransportTrack | null;
  readonly markers: ReadonlyArray<CommGraphTransportMarker>;
}

/**
 * The widths the texts beside the track keep, in pixels, and the length they
 * count as for the gaps between the controls, or `null` for their own.
 */
interface CommGraphKeptWidths {
  readonly counted: string | null;
  readonly speed: number | null;
  readonly time: number | null;
  readonly label: number | null;
}

const OWN_WIDTHS: CommGraphKeptWidths = {
  counted: null,
  speed: null,
  time: null,
  label: null,
};

/** What a drag keeps from its start to its end. */
interface CommGraphDrag {
  readonly bar: CommGraphBar;
  readonly widths: CommGraphKeptWidths;
}

function markerTitle(event: CommGraphEvent): string {
  const cached = markerTitles.get(event);
  if (cached !== undefined) return cached;
  const title = buildMarkerTitle(event);
  markerTitles.set(event, title);
  return title;
}

function buildMarkerTitle(event: CommGraphEvent): string {
  const when = cursorTimeText(event.timestamp);
  const text = event.messageText;
  if (text === null || text.length === 0) return when;
  const preview = formatSingleLine(markdownToPlainText(text), {
    maxLength: MARKER_PREVIEW_MAX_CHARS,
    ellipsis: "…",
  });
  if (preview.length === 0) return when;
  return `${when} — ${preview}`;
}

export function CommGraphTransportBar(props: CommGraphTransportBarProps) {
  const { epicId, held } = props;
  const { events, newer, older, opened, wholeSnapshot } = held;
  const transport = useCommGraphTransport(epicId, held);

  // ONE MEMO, from the same array: the markers index into the track's own
  // offsets, so a track built from a different log than the markers were would
  // place them by somebody else's arithmetic. OF THE ARRAY ALONE: it can be the
  // task's whole history, and what is known of its ends changes on its own.
  const drawn = useMemo(() => {
    const track = commGraphTransportTrack(events);
    const markers =
      track === null ? [] : commGraphTransportMarkers(events, track);
    return { events, track, markers };
  }, [events]);
  const current = useMemo(
    (): CommGraphBar => ({ ...drawn, older, newer, opened, wholeSnapshot }),
    [drawn, newer, older, opened, wholeSnapshot],
  );

  // A DRAG KEEPS THE BAR IT BEGAN ON. Reaching for a message can bring a page
  // in and let another go, and marks that moved under the pointer would make
  // the place it holds mean another message. So would a track that changed its
  // width or its row. The texts beside it and the gaps between them decide both,
  // and keep the widths they were drawn at when another font arrives. A change of
  // the text size, which can come from another window, is like one of the tile's
  // size: it lays the bar out anew, and they keep the widths they have then.
  const [drag, setDrag] = useState<CommGraphDrag | null>(null);
  const widths = drag?.widths ?? OWN_WIDTHS;
  const bar = drag?.bar ?? current;
  const isEmpty = bar.events.length === 0;
  const hasEarlier = bar.older !== "end" && !isEmpty;
  const hasLater = bar.newer !== "end" && !isEmpty;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const speedTextRef = useRef<HTMLSpanElement | null>(null);
  const timeRef = useRef<HTMLSpanElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const drawnWidths = useCallback(
    (): CommGraphKeptWidths => ({
      counted: countedWidth(rowRef.current),
      speed: drawnWidth(speedTextRef.current),
      time: drawnWidth(timeRef.current),
      label: drawnWidth(labelRef.current),
    }),
    [],
  );
  const startDrag = useCallback(() => {
    setDrag({ bar: current, widths: drawnWidths() });
  }, [current, drawnWidths]);
  const endDrag = useCallback(() => setDrag(null), []);
  const isDragging = drag !== null;
  useLayoutEffect(() => {
    if (!isDragging) return;
    const keep = (next: CommGraphKeptWidths) =>
      setDrag((held) => (held === null ? null : { ...held, widths: next }));
    return onRootFontSizeChange(() => {
      // Both commit here, so that no move can read the track between them.
      flushSync(() => keep(OWN_WIDTHS));
      const next = drawnWidths();
      flushSync(() => keep(next));
    });
  }, [drawnWidths, isDragging]);
  const barRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const focusTrack = useCallback(() => trackRef.current?.focus(), []);
  const speedRef = useFocusHandedOn(focusTrack);

  const { moveTo } = transport;
  const seekToFraction = useCallback(
    (fraction: number) => {
      if (bar.track === null) return;
      const move = commGraphMoveToFraction(bar, bar.track, fraction);
      if (move !== null) moveTo(move.to);
    },
    [bar, moveTo],
  );

  const rowStyle: RowStyle = {
    "--comm-graph-bar-texts": widths.counted ?? `${BAR_LETTERS}ch`,
    "--bar-speed-text":
      widths.speed === null
        ? `${LONGEST_SPEED_TEXT.length}ch`
        : `${widths.speed}px`,
  };
  const trackStyle: AbsentRoomStyle = {
    "--bar-absent": absentRoom({ isEmpty, hasEarlier, hasLater }),
  };

  return (
    <div
      data-testid="comm-graph-transport"
      // In the font of its texts, for the limits in `ch` (`styles/comm-graph.css`).
      className="@container/comm-graph-bar w-full min-w-0 shrink-0 border-t border-border/60 bg-background px-2 text-ui-xs font-medium"
      ref={barRef}
    >
      <div
        className={cn(
          "comm-graph-bar-row flow-root pt-[calc(0.125rem+var(--bar-gap)/2)] pb-[calc(var(--bar-gap)/2-0.125rem)] [reading-flow:source-order] comm-graph-bar-least:[--bar-speed:0px]",
          hasEarlier &&
            "[--bar-earlier:calc(1.5rem+var(--bar-gap))] comm-graph-bar-endless:[--bar-earlier:0px]",
        )}
        style={rowStyle}
        ref={rowRef}
      >
        <div className="float-left mb-1 flex gap-(--bar-gap)">
          <ButtonGroup>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label={
                transport.playing ? "Pause playback" : "Play timeline"
              }
              data-testid="comm-graph-transport-play"
              disabled={isEmpty}
              onClick={transport.togglePlay}
            >
              {transport.playing ? <PauseIcon /> : <PlayIcon />}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label={`Playback speed ${transport.speed}x`}
              data-testid="comm-graph-transport-speed"
              ref={speedRef}
              // No wider than the room it counts as. In a page zoomed out its
              // border is drawn wider than the pixel counted for it.
              className="max-w-(--bar-speed) tabular-nums comm-graph-bar-least:hidden"
              onClick={transport.cycleSpeed}
            >
              {/* No wider than it counts as, in a font whose × is wide too. */}
              <span
                ref={speedTextRef}
                className="flex max-w-(--bar-speed-text) justify-center *:shrink-0"
                style={{ width: widths.speed ?? undefined }}
              >
                <ReservedText longest={LONGEST_SPEED_TEXT}>
                  {speedText(transport.speed)}
                </ReservedText>
              </span>
            </Button>
          </ButtonGroup>
          {!hasEarlier ? null : (
            <CommGraphEndMark
              label="Earlier messages"
              testId="comm-graph-transport-earlier"
              icon={<ChevronFirstIcon />}
              onPress={transport.goToFirst}
              onFocusLost={focusTrack}
            />
          )}
        </div>
        {/*
          NOTHING HELD: no reading to hold room for. And with nothing captured
          there is no Live badge either: "Live" next to an empty track reads as a
          feed that is stuck, when the truth is that there has been nothing to
          feed. The track itself says so.
        */}
        {isEmpty ? null : (
          <CommGraphEndControls
            transport={transport}
            timeRef={timeRef}
            timeWidth={widths.time}
            labelRef={labelRef}
            labelWidth={widths.label}
            hasLater={hasLater}
            onFocusLost={focusTrack}
          />
        )}
        <div
          className="mb-1 flow-root min-w-[min(100%,calc(6rem+var(--bar-gap)+var(--bar-absent)))]"
          style={trackStyle}
        >
          <CommGraphTransportTrackArea
            transport={transport}
            bar={bar}
            isLogEmpty={commGraphIsLogEmpty(held)}
            barRef={barRef}
            trackRef={trackRef}
            onSeekToFraction={seekToFraction}
            onDragStart={startDrag}
            onDragEnd={endDrag}
          />
        </div>
      </div>
    </div>
  );
}

interface RowStyle extends CSSProperties {
  readonly "--comm-graph-bar-texts": string;
  readonly "--bar-speed-text": string;
}

interface AbsentRoomStyle extends CSSProperties {
  readonly "--bar-absent": string;
}

/**
 * The room of the controls that are not there, which the track leaves too. So
 * the bar has the same rows at a width with the end marks and without, and the
 * canvas above it keeps its height as one comes and goes. An empty log leaves the
 * room its texts would count as, which is at least what they take.
 */
function absentRoom(props: {
  readonly isEmpty: boolean;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}): string {
  const { isEmpty, hasEarlier, hasLater } = props;
  const ends = [hasEarlier, hasLater].filter((isThere) => !isThere).length;
  const others = `1.625rem + 2px + ${RESERVED_TIME_TEXT.length + FOLLOW_LIVE_LABEL.length}ch + 2 * var(--bar-gap)`;
  return `calc(${ends} * (1.5rem + var(--bar-gap)) + ${isEmpty ? others : "0px"})`;
}

function countedWidth(element: Element | null): string | null {
  if (element === null) return null;
  const style = getComputedStyle(element);
  return style.getPropertyValue("--comm-graph-bar-texts");
}

function drawnWidth(element: Element | null): number | null {
  return element === null ? null : element.getBoundingClientRect().width;
}

/**
 * Calls `onChange` once the page has another size for its `rem`. The setting is
 * ahead of the page, which gets it in an effect. Returns the undo.
 */
function onRootFontSizeChange(onChange: () => void): () => void {
  const root = document.documentElement;
  let size = root.style.fontSize;
  const observer = new MutationObserver(() => {
    if (root.style.fontSize === size) return;
    size = root.style.fontSize;
    onChange();
  });
  observer.observe(root, { attributes: true, attributeFilter: ["style"] });
  return () => observer.disconnect();
}

/**
 * Calls `onFocusLost` when a button of the bar goes, or hides in a bar that gets
 * too narrow for it, while a person has it focused: they must not be left
 * without a place in the bar. Returns the button's ref.
 */
function useFocusHandedOn(
  onFocusLost: () => void,
): RefObject<HTMLButtonElement | null> {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (button === null) return;
    const isHidden = () => button.getClientRects().length === 0;
    // A hidden button has lost its focus by the time its size is reported, so
    // it is kept in mind that it had it. Leaving the window keeps it too.
    let hadFocus = document.activeElement === button;
    const handleFocus = () => {
      hadFocus = true;
    };
    const handleBlur = () => {
      hadFocus = isHidden() || document.activeElement === button;
    };
    const observer = new ResizeObserver(() => {
      if (!hadFocus || !isHidden()) return;
      hadFocus = false;
      // Unless it has gone to something else since.
      const { activeElement, body } = document;
      if (activeElement === body || activeElement === button) onFocusLost();
    });
    button.addEventListener("focus", handleFocus);
    button.addEventListener("blur", handleBlur);
    observer.observe(button);
    return () => {
      observer.disconnect();
      button.removeEventListener("focus", handleFocus);
      button.removeEventListener("blur", handleBlur);
      // Here the button is still in the document, and so still has its focus.
      if (document.activeElement === button) onFocusLost();
    };
  }, [onFocusLost]);
  return buttonRef;
}

/**
 * The mark of an end with more messages beyond it, which leads to them. It goes
 * once they are held.
 */
function CommGraphEndMark(props: {
  readonly label: string;
  readonly testId: string;
  readonly icon: ReactNode;
  readonly onPress: () => void;
  readonly onFocusLost: () => void;
}) {
  const buttonRef = useFocusHandedOn(props.onFocusLost);
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={4}
      align="center"
    >
      <Button
        ref={buttonRef}
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={props.label}
        data-testid={props.testId}
        className="pointer-events-auto shrink-0 comm-graph-bar-endless:hidden"
        onClick={props.onPress}
      >
        {props.icon}
      </Button>
    </TooltipWrapper>
  );
}

/**
 * A BAR TOO NARROW FOR A TRACK TO DRAG ON GIVES IT A ROW OF ITS OWN, across the
 * whole bar and below the controls: one that beside them has less than 6rem.
 * The controls float to the two sides. A box that is a `flow-root` takes the
 * room between floats, or goes below them all where that is less than its least
 * width. The controls at the end are given no more room than those at the start
 * leave, so the two floats are always in one row.
 *
 * FLOATS HAVE TO COME FIRST, so the track is the last of the bar's elements.
 * `reading-order` keeps it between the controls for the Tab key.
 *
 * The room below each row is the row's own margin. A gap would need to know
 * whether there is a second one.
 */
const TRACK_BOX = "comm-graph-bar-track relative h-6 rounded-sm bg-muted/40";

interface CommGraphTransportTrackProps {
  readonly transport: CommGraphTransport;
  readonly bar: CommGraphBar;
  readonly barRef: RefObject<HTMLDivElement | null>;
  readonly trackRef: RefObject<HTMLDivElement | null>;
  readonly onSeekToFraction: (fraction: number) => void;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
}

/**
 * The scrubber itself. Split out so the bar stays a layout shell and the track's
 * one real subtlety - what it means when there is nothing to scrub - lives in
 * one place.
 *
 * THE TWO TRACKS ARE TWO COMPONENTS, so that everything the scrubbing track
 * holds - the pointer it is hovering, the delay it has paid, the timer paying
 * it - is dropped with it. The log can empty while a label is armed (a
 * frontier can prune every row), and the empty track has no pointer handlers
 * to notice the pointer leaving. Held above the split, that state would
 * survive the empty interval and open a label the moment a row came back,
 * wherever the pointer had gone meanwhile.
 */
function CommGraphTransportTrackArea(
  props: CommGraphTransportTrackProps & { readonly isLogEmpty: boolean },
) {
  const { isLogEmpty, ...track } = props;
  if (track.bar.events.length === 0) {
    return (
      <CommGraphEmptyTrack
        following={track.transport.following}
        isLogEmpty={isLogEmpty}
      />
    );
  }
  return <CommGraphScrubTrack {...track} />;
}

function CommGraphScrubTrack(props: CommGraphTransportTrackProps) {
  const { bar, barRef, trackRef, transport } = props;
  const { onDragEnd, onDragStart, onSeekToFraction } = props;
  const { events, markers, track } = bar;
  const playhead = commGraphPlayheadFraction(events, transport.cursor, track);
  const cursorIndex = commGraphCursorIndex(events, transport.cursor);

  // THE HOVER IS WHERE THE POINTER IS, not which tick it was on. Rows landing
  // while history arrives rescale every tick, so a tick chosen at the last
  // pointer move can drift away from a pointer that has not moved, and a row
  // can be pruned outright. The tick under the pointer is therefore resolved
  // against the CURRENT markers on every render, from the pointer's last
  // position, and a tick that has drifted out of reach shows nothing.
  const [hoverPointer, setHoverPointer] = useState<PointerOnTrack | null>(null);
  const [hoverArmed, setHoverArmed] = useState(false);
  const hoverDelayRef = useRef<number | null>(null);

  const cancelHoverDelay = useCallback(() => {
    if (hoverDelayRef.current === null) return;
    window.clearTimeout(hoverDelayRef.current);
    hoverDelayRef.current = null;
  }, []);

  useEffect(() => cancelHoverDelay, [cancelHoverDelay]);

  const endHover = useCallback(() => {
    cancelHoverDelay();
    setHoverArmed(false);
    setHoverPointer(null);
  }, [cancelHoverDelay]);

  // A label can lie over the controls, and a person who goes through them by
  // key has to see the one they are on. The pointer that rests on the track
  // meanwhile gets no label, until it moves after that. A key pressed on a button
  // that got its focus from a press shows the focus too.
  const handleFocusShown = useEffectEvent(() => {
    if (hasFocusShownOnButton(barRef.current)) endHover();
  });
  useEffect(() => {
    const element = barRef.current;
    if (element === null) return;
    element.addEventListener("focusin", handleFocusShown);
    element.addEventListener("keydown", handleFocusShown);
    return () => {
      element.removeEventListener("focusin", handleFocusShown);
      element.removeEventListener("keydown", handleFocusShown);
    };
  }, [barRef]);

  const pointerOnTrack = useCallback(
    (clientX: number): PointerOnTrack | null => {
      const element = trackRef.current;
      if (element === null) return null;
      return measurePointerOnTrack(element, clientX);
    },
    [trackRef],
  );

  // A RESIZE MOVES THE TICKS UNDER A STILL POINTER. The fraction a hover was
  // stored at was measured against the track as it was at the last pointer
  // event; a window, sidebar or split resize changes the track's width, and
  // the same screen position is then a different place along it. So the
  // stored screen position is re-measured against the new rect whenever the
  // track resizes. The epic canvas is tiled and does not pan, so resizing is
  // the only way the track moves while the pointer rests on it; a move that
  // takes the track out from under the pointer altogether reaches the track
  // as `pointerleave`.
  useEffect(() => {
    const element = trackRef.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => {
      setHoverPointer((current) =>
        current === null
          ? null
          : measurePointerOnTrack(element, current.clientX),
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [trackRef]);

  // The pointer that began the drag. Until it is let go, no other one moves the
  // cursor or ends the drag, such as a second finger on the track.
  const dragPointerRef = useRef<number | null>(null);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (dragPointerRef.current !== null) return;
      const pointer = pointerOnTrack(event.clientX);
      if (pointer === null) return;
      // Capture so a drag that leaves the track keeps scrubbing instead of
      // stopping wherever the pointer crossed the edge.
      event.currentTarget.setPointerCapture(event.pointerId);
      dragPointerRef.current = event.pointerId;
      // A drag carries no label. It never did: with the pointer captured the
      // ticks stopped receiving it, so none of their tooltips could open.
      setHoverPointer(null);
      onDragStart();
      onSeekToFraction(pointer.fraction);
    },
    [onDragStart, onSeekToFraction, pointerOnTrack],
  );

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const pointer = pointerOnTrack(event.clientX);
      if (pointer === null) return;
      if (dragPointerRef.current !== null) {
        if (dragPointerRef.current === event.pointerId) {
          onSeekToFraction(pointer.fraction);
        }
        return;
      }
      if (hasFocusShownOnButton(barRef.current)) return;
      // Armed from a move as well as from entering, because a track that
      // mounts under a resting pointer is never entered.
      if (!hoverArmed && hoverDelayRef.current === null) {
        hoverDelayRef.current = window.setTimeout(() => {
          hoverDelayRef.current = null;
          setHoverArmed(true);
        }, MARKER_HOVER_DELAY_MS);
      }
      // A render per move while the pointer is over the track, and a cheap
      // one: the tick layer below is memoized on `markers`, which a move does
      // not change, and the label is keyed so the same tick is not remounted.
      setHoverPointer(pointer);
    },
    [barRef, hoverArmed, onSeekToFraction, pointerOnTrack],
  );

  // `pointerleave` alone is not enough: it is not delivered while the track
  // holds the pointer, so a drag that ends outside the track would leave the
  // hover set. Releasing clears the tick and keeps the delay paid - the
  // pointer has not left.
  const handleRelease = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (dragPointerRef.current !== event.pointerId) return;
      dragPointerRef.current = null;
      setHoverPointer(null);
      onDragEnd();
    },
    [onDragEnd],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowRight") {
        event.preventDefault();
        transport.stepForward();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        transport.stepBackward();
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        transport.goToFirst();
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        transport.followLive();
      }
    },
    [transport],
  );

  const hoveredMarker = hoverArmed
    ? markerUnderPointer(markers, hoverPointer)
    : null;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="Event timeline"
      aria-valuemin={0}
      aria-valuemax={events.length - 1}
      aria-valuenow={cursorIndex}
      aria-valuetext={positionText(transport, cursorIndex)}
      data-testid="comm-graph-transport-track"
      data-following={transport.following ? "true" : "false"}
      data-empty="false"
      className={cn(
        TRACK_BOX,
        // Else the browser takes a finger that moves here for a scroll, and ends
        // its drag.
        "cursor-pointer touch-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handleRelease}
      onPointerCancel={handleRelease}
      onLostPointerCapture={handleRelease}
      onPointerLeave={endHover}
      onKeyDown={handleKeyDown}
    >
      {/* Elapsed fill: everything the graph is currently showing. */}
      <div
        aria-hidden
        data-testid="comm-graph-transport-elapsed"
        className="absolute inset-y-0 left-0 rounded-sm bg-primary/10"
        style={{ width: `${playhead * 100}%` }}
      />
      <CommGraphTransportMarkerLayer markers={markers} />
      <div
        aria-hidden
        data-testid="comm-graph-transport-playhead"
        className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-primary"
        style={{ left: `${playhead * 100}%` }}
      />
      {/*
        KEYED BY THE ROW AND WHERE IT IS DRAWN, so that anything which moves
        the label's anchor is a remount and not a move. Radix places a label
        against its anchor when it mounts and then watches the anchor for
        movement - and that watcher gives up on an anchor with no size, which
        this one is. One persistent anchor sliding along the track would leave
        its label over the first tick hovered; one keyed by the row alone
        would leave it behind when rows land and the hovered tick rescales.
      */}
      {hoveredMarker === null ? null : (
        <CommGraphMarkerHover
          key={`${hoveredMarker.key}@${hoveredMarker.fraction}`}
          marker={hoveredMarker}
        />
      )}
    </div>
  );
}

/** The position as a screen reader says it, with the time the bar shows. */
function positionText(
  transport: CommGraphTransport,
  cursorIndex: number,
): string {
  if (transport.following) return "Live";
  const event = `Event ${cursorIndex + 1}`;
  return transport.cursorMs === null
    ? event
    : `${event}, ${cursorTimeText(transport.cursorMs)}`;
}

/** Whether a button in `element` has the focus, and the focus shows. */
function hasFocusShownOnButton(element: Element | null): boolean {
  return (element?.querySelector("button:focus-visible") ?? null) !== null;
}

interface PointerOnTrack {
  /** The pointer's viewport x, kept so a resized track can re-measure it. */
  readonly clientX: number;
  /** Where along the track the pointer is; outside 0..1 when it is past an end. */
  readonly fraction: number;
  /** The track's laid-out width in pixels, to turn a reach in pixels into a fraction. */
  readonly width: number;
}

/**
 * Where a viewport x falls along the track as it is laid out now.
 *
 * `null` for a track with no width: jsdom (and a track that has not been laid
 * out yet) reports zero, and dividing by it would seek to NaN, so a pointer
 * seek simply does not happen until there is a real track to seek along.
 */
function measurePointerOnTrack(
  track: HTMLElement,
  clientX: number,
): PointerOnTrack | null {
  const rect = track.getBoundingClientRect();
  if (rect.width <= 0) return null;
  return {
    clientX,
    fraction: (clientX - rect.left) / rect.width,
    width: rect.width,
  };
}

/** The tick within reach of the pointer, among the ticks drawn now. */
function markerUnderPointer(
  markers: ReadonlyArray<CommGraphTransportMarker>,
  pointer: PointerOnTrack | null,
): CommGraphTransportMarker | null {
  if (pointer === null) return null;
  const index = commGraphMarkerIndexNearFraction(
    markers,
    pointer.fraction,
    MARKER_HOVER_REACH_PX / pointer.width,
  );
  return index === null ? null : markers[index];
}

/**
 * THE ONE LABEL THE TRACK HAS.
 *
 * Every tick used to carry its own Radix tooltip. This is the only one now,
 * and it exists only while a tick is hovered: an invisible anchor on the
 * hovered tick's spot, with a label that is simply open. The track decides
 * when (see `MARKER_HOVER_DELAY_MS`) and which tick; Radix only places it.
 *
 * NO ENTRY ANIMATION, on purpose. A label opened this way mounts as
 * `instant-open`, which the tooltip's entry classes do not match. For a label
 * that follows the pointer from tick to tick that is the right reading: it
 * moves, it does not keep arriving.
 *
 * This is also the only place a title is built - see `markerTitles`.
 */
function CommGraphMarkerHover(props: {
  readonly marker: CommGraphTransportMarker;
}) {
  const { marker } = props;
  return (
    <TooltipWrapper
      open
      label={markerTitle(marker.event)}
      side="top"
      sideOffset={4}
      align="center"
    >
      <span
        aria-hidden
        data-testid="comm-graph-transport-marker-hover"
        data-marker-key={marker.key}
        className="pointer-events-none absolute inset-y-0 w-0"
        style={{ left: `${marker.fraction * 100}%` }}
      />
    </TooltipWrapper>
  );
}

/**
 * THE TICKS, AND NOTHING ELSE.
 *
 * ONE BARE ELEMENT PER TICK. Each used to be wrapped in its own Radix
 * tooltip, which is about ten components and a click handler per tick - and a
 * row landing moves every tick, because the track it is a fraction of just
 * grew. So while an epic's history was still arriving, every row that landed
 * reconciled a tooltip for every row already there: a few thousand rows became
 * a few hundred thousand component instances, the main thread stopped
 * answering, and the heap grew by gigabytes faster than it could be collected.
 * A tick is now the one element that is actually drawn, and the label is the
 * track's business - see `CommGraphMarkerHover`.
 *
 * `pointer-events-none` so that a tick is never what the pointer is over: the
 * track resolves the hovered tick from the pointer's position, and nothing
 * drawn inside it should take part in hit-testing.
 *
 * Split out and memoized because the track around it re-renders on every step
 * of playback - the playhead and the elapsed fill are what a step MOVES - and
 * on every change of hover, and the ticks are not among the things that moved.
 * `markers` comes from one memo over `events`, so this re-renders exactly when
 * rows land - which is also the only time a fraction can change.
 */
const CommGraphTransportMarkerLayer = memo(
  function CommGraphTransportMarkerLayer(props: {
    readonly markers: ReadonlyArray<CommGraphTransportMarker>;
  }) {
    return (
      <>
        {props.markers.map((marker) => (
          <span
            key={marker.key}
            aria-hidden
            data-testid={`comm-graph-transport-marker-${marker.key}`}
            data-kind={marker.hasNotice ? "a2a_notice" : marker.event.kind}
            className={cn(
              "pointer-events-none absolute top-1 bottom-1 w-px -translate-x-1/2",
              marker.hasNotice ? "bg-warning/70" : "bg-foreground/25",
            )}
            style={{ left: `${marker.fraction * 100}%` }}
          />
        ))}
      </>
    );
  },
);

/**
 * WITH NOTHING CAPTURED THERE IS NO SLIDER, not a slider that reports
 * nonsense. An empty epic has no positions to be at, so declaring
 * `min=0 max=0 valuenow=-1` would put a focusable control in the tab order
 * that announces a value outside its own range and moves nowhere when driven.
 *
 * The empty track SAYS it is empty instead. A blank bar beside a disabled play
 * button reads as a control that is broken; a word in its place reads as a log
 * that has nothing in it yet - which is the only thing that is true. Short and
 * literal: created rows are events too, so this is not "no messages". A log not
 * known to be empty says nothing here.
 */
function CommGraphEmptyTrack(props: {
  readonly following: boolean;
  readonly isLogEmpty: boolean;
}) {
  return (
    <div
      aria-disabled
      data-testid="comm-graph-transport-track"
      data-following={props.following ? "true" : "false"}
      data-empty="true"
      className={cn(
        TRACK_BOX,
        "flex cursor-default items-center justify-center",
      )}
    >
      {!props.isLogEmpty ? null : (
        <span
          data-testid="comm-graph-transport-empty"
          className="text-ui-xs text-muted-foreground"
        >
          No events yet
        </span>
      )}
    </div>
  );
}

/**
 * The controls at the bar's end: the mark of later messages, the time and the
 * Live badge. They take the room of all their texts in full where the bar has
 * it. Where it has not, they give way in turn, by CSS alone
 * (`styles/comm-graph.css`): the badge's words for its icon, the words in the
 * time, the end marks, the seconds, and then the time itself.
 *
 * What gives way goes out of the drawing and not out of the page: a screen
 * reader still has the badge's words and the whole time.
 *
 * The two boxes in here are as wide as their texts in full even where they stand
 * out over the controls at the start, and so must not take their presses.
 */
function CommGraphEndControls(props: {
  readonly transport: CommGraphTransport;
  /** Whether there are messages after the held ones. */
  readonly hasLater: boolean;
  readonly onFocusLost: () => void;
  readonly timeRef: RefObject<HTMLSpanElement | null>;
  /** The width the time keeps, or `null` for its own. */
  readonly timeWidth: number | null;
  readonly labelRef: RefObject<HTMLSpanElement | null>;
  /** The width the badge's words keep, or `null` for their own. */
  readonly labelWidth: number | null;
}) {
  const { transport } = props;
  return (
    <div className="pointer-events-none float-right mb-1 ml-(--bar-gap) flex max-w-(--bar-room) justify-end [reading-order:1] *:shrink-0">
      <div className="flex items-center justify-end gap-(--bar-gap) *:shrink-0">
        <div className="flex items-center justify-end gap-(--bar-gap) *:shrink-0">
          {!props.hasLater ? null : (
            <CommGraphEndMark
              label="Later messages"
              testId="comm-graph-transport-later"
              icon={<ChevronLastIcon />}
              onPress={transport.followLive}
              onFocusLost={props.onFocusLost}
            />
          )}
          <CommGraphCursorTime
            cursorMs={transport.cursorMs}
            timeRef={props.timeRef}
            width={props.timeWidth}
          />
        </div>
        {/* Without the time its words would have room again for a pixel or two. */}
        <div className="comm-graph-bar-live flex comm-graph-bar-timeless:max-w-(--bar-live-icon)">
          <CommGraphFollowLiveButton
            transport={transport}
            labelRef={props.labelRef}
            labelWidth={props.labelWidth}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * One line of `children`, or `fallback` in its place where that line is wider
 * than this box. The line comes after a strut of no width, so it wraps where it
 * does not fit; the second line is outside of what is drawn, and the fallback is
 * a line above the end of whichever is the last.
 *
 * Letters are higher than their line where a person has set a least text size,
 * so half a digit's width above and below it is drawn too, and the lines are far
 * enough apart that nothing of the other one is.
 */
function FirstFit(props: {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
}) {
  return (
    <span className="-my-[0.5ch] box-content block h-lh min-w-0 overflow-y-clip py-[0.5ch]">
      <span className="relative flex flex-wrap justify-end gap-y-[3ch]">
        <span className="h-lh" />
        <span className="h-lh shrink-0 whitespace-nowrap">
          {props.children}
        </span>
        <span
          aria-hidden
          className="absolute inset-x-0 top-[calc(100%-2lh-3ch)] flex h-lh items-center justify-end whitespace-nowrap"
        >
          {props.fallback}
        </span>
      </span>
    </span>
  );
}

/**
 * WHICH MOMENT A DETACHED GRAPH IS SHOWING.
 *
 * It used to be a chip over the office floor - `Paused at 14:32:07` in the
 * top-left corner, the last read-only sentence drawn over the drawing, and
 * removed with the rest of them ("no more hidden labels or
 * anything left now, right?").
 *
 * The reading itself is worth keeping, because nothing else says it: a floor
 * scrubbed back to an hour ago is pixel-identical to a live one, and the
 * playhead gives a position without a time. So it moved to the scrubber, where
 * a media player puts it and where it costs a canvas nothing - the same value
 * the chip read (the cursor's time), in the bar that owns the cursor.
 *
 * NO "PAUSED AT" / "REPLAYING" PREFIX any more. The chip carried one because it
 * stood alone over a floor; here it sits a few pixels from the play/pause
 * button, which is already showing which of the two this is.
 *
 * NOTHING WHILE LIVE - not the current time, which would be a clock, and not a
 * dash holding the space. Live has no cursor to report, and the Live badge
 * beside it says so. Nothing either while the first message is asked for and
 * its time is not known yet.
 *
 * BUT IT HOLDS ITS FOOTPRINT WHILE LIVE, which is a different question and one
 * the chip never had to answer. This sits in the bar beside a track that has
 * what is left of the row, so a readout that mounts on the first seek TAKES
 * ITS WIDTH OUT OF THE TRACK - and the first seek is a pointer-down ON that
 * track. The playhead would land some seventy pixels left of the finger that
 * placed it, every marker would slide with it, and the next `pointermove`
 * would measure a narrower rect and resolve the same screen position to a
 * different row. So the width is reserved by an invisible time and the reading
 * is laid over it: the footprint is a CONSTANT, and nothing moves when a
 * cursor appears. It is the constant of the whole time, also where only a
 * shorter form of it is drawn.
 *
 * AND THE RESERVATION IS EXACT, because the clock it reserves for cannot vary
 * in width. Two earlier attempts reserved a MEASURED width - the newest row's
 * time, then the longest of twenty-four hourly probes - and both were
 * approximations dressed as guarantees: a locale's `9:05:09 AM` is a character
 * shorter than its `12:05:09 PM`, and once that was handled by character
 * count, `AM` and `PM` are still two different widths in a proportional face
 * at the same length. A reservation you have to measure is one that is wrong
 * somewhere you did not probe. {@link TRANSPORT_TIME_FORMAT} removes the
 * variance instead of chasing it - see there.
 */
function CommGraphCursorTime(props: {
  readonly cursorMs: number | null;
  readonly timeRef: RefObject<HTMLSpanElement | null>;
  readonly width: number | null;
}) {
  const { cursorMs, timeRef, width } = props;
  const short = cursorMs === null ? null : shortTimeTexts(cursorMs);
  return (
    <span
      data-testid="comm-graph-transport-clock"
      className="comm-graph-bar-clock text-muted-foreground tabular-nums comm-graph-bar-minutes:max-w-[5ch] comm-graph-bar-timeless:sr-only"
    >
      <FirstFit
        fallback={
          short === null ? null : (
            <span className="font-normal">
              <span
                data-testid="comm-graph-transport-cursor-time-compact"
                className="comm-graph-bar-minutes:hidden"
              >
                {short.compact}
              </span>
              <span
                data-testid="comm-graph-transport-cursor-time-minutes"
                className="hidden comm-graph-bar-minutes:inline"
              >
                {short.minutes}
              </span>
            </span>
          )
        }
      >
        <span
          ref={timeRef}
          className="relative block font-normal"
          style={{ width: width ?? undefined }}
        >
          <span
            aria-hidden
            data-testid="comm-graph-transport-cursor-time-reserve"
            className="invisible"
          >
            {RESERVED_TIME_TEXT}
          </span>
          {cursorMs === null ? null : (
            <span
              data-testid="comm-graph-transport-cursor-time"
              className="absolute inset-0"
            >
              {cursorTimeText(cursorMs)}
            </span>
          )}
        </span>
      </FirstFit>
    </span>
  );
}

/**
 * THE BAR'S CLOCK, in a shape whose rendered width is the same at every
 * instant - which is what lets the readout above reserve its room exactly
 * rather than approximately.
 *
 * Every field is two digits and the hour cycle is `h23`, so the output is
 * digits and separators and NOTHING ELSE: no day period, so no `AM` against
 * `PM`; no one-digit hour against a two-digit one. `tabular-nums` on the
 * element gives every digit the same advance, and a locale's separators do not
 * change with the time, so the string is the same width whenever it is read.
 * `comm-graph-transport-bar-cost.test.ts` pins both halves of that - one
 * length across the whole day, and not a letter in it.
 *
 * The locale still chooses the separators and the field order; what is fixed
 * is the SHAPE. A 12-hour locale reads 14:32:07 here rather than 2:32:07 PM,
 * which is the price of the guarantee and a fair one under a scrubber, where
 * the neighbouring speed is `tabular-nums` for the same reason.
 *
 * ONE formatter for the readout and the marker labels alike - two clocks in
 * one bar disagreeing about how to write an instant is its own defect, and
 * constructing an `Intl.DateTimeFormat` is expensive enough to hoist out of a
 * function the readout calls on every step.
 */
const TRANSPORT_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** One spelling of an instant, so the reading and its reserved box agree. */
function cursorTimeText(timestamp: number): string {
  return TRANSPORT_TIME_FORMAT.format(timestamp);
}

/**
 * The same instant in less room: without the words some locales write in it,
 * which are colons here, and without the seconds after that. Of the clock's own
 * parts, so that it has the same hours, digits and separators.
 */
function shortTimeTexts(timestamp: number): {
  readonly compact: string;
  readonly minutes: string;
} {
  const parts = TRANSPORT_TIME_FORMAT.formatToParts(timestamp);
  const seconds = parts.findIndex((part) => part.type === "second");
  const texts = parts.map((part) =>
    part.type === "literal" && /\p{Letter}/u.test(part.value)
      ? ":"
      : part.value,
  );
  return {
    compact: texts.slice(0, seconds + 1).join(""),
    minutes: texts.slice(0, seconds - 1).join(""),
  };
}

/**
 * Any instant at all, because they are all the same width - see
 * {@link TRANSPORT_TIME_FORMAT}. Held as a constant rather than formatted per
 * render: this is read on every tick of playback.
 */
const RESERVED_TIME_TEXT = cursorTimeText(0);

/** A label in the room of the longest one its control shows. */
function ReservedText(props: {
  readonly longest: string;
  readonly children: string;
}) {
  return (
    <span className="grid text-left">
      <span aria-hidden className="invisible col-start-1 row-start-1">
        {props.longest}
      </span>
      <span className="col-start-1 row-start-1">{props.children}</span>
    </span>
  );
}

function speedText(speed: number): string {
  return `${speed}×`;
}

const LONGEST_SPEED_TEXT = COMM_GRAPH_PLAYBACK_SPEEDS.map(speedText).reduce(
  (longest, text) => (text.length > longest.length ? text : longest),
);

const FOLLOW_LIVE_LABEL = "Follow live";

/** How many characters the bar's texts have in full. */
const BAR_LETTERS =
  LONGEST_SPEED_TEXT.length +
  RESERVED_TIME_TEXT.length +
  FOLLOW_LIVE_LABEL.length;

/**
 * The Live badge. A TOGGLE, not a one-way door: pressed while detached it
 * re-attaches and remembers where you were; pressed again while live it takes
 * you back there. With nothing to go back to it is a plain "Live".
 */
function CommGraphFollowLiveButton(props: {
  readonly transport: CommGraphTransport;
  readonly labelRef: RefObject<HTMLSpanElement | null>;
  readonly labelWidth: number | null;
}) {
  const { labelRef, labelWidth, transport } = props;
  const canReturn = transport.following && transport.returnCursor !== null;
  const label = transport.following ? "Live" : FOLLOW_LIVE_LABEL;
  const [isTooltipOpen, setIsTooltipOpen] = useState(false);
  const button = (
    <Button
      type="button"
      size="xs"
      variant="muted"
      aria-pressed={transport.following}
      data-testid="comm-graph-transport-follow-live"
      data-following={transport.following ? "true" : "false"}
      data-can-return={canReturn ? "true" : "false"}
      onClick={canReturn ? transport.returnToReplay : transport.followLive}
      className="pointer-events-auto min-w-0 shrink"
    >
      <LivePulse
        size="xs"
        tone={transport.following ? "active" : "idle"}
        // Following is a mode, not work: the dot holds still in both.
        running={false}
        ariaLabel={
          transport.following ? "Following live" : "Detached from live"
        }
        className="shrink-0"
      />
      {/*
        THE ROOM OF THE LONGER LABEL, in both states, for the reason the time
        beside it holds its own: a drag that leaves live must not narrow the
        track under the pointer.
      */}
      <FirstFit
        // Beside the dot, which alone does not say what it is.
        fallback={<RadioIcon />}
      >
        <span
          ref={labelRef}
          className="block"
          style={{ width: labelWidth ?? undefined }}
        >
          <ReservedText longest={FOLLOW_LIVE_LABEL}>{label}</ReservedText>
        </span>
      </FirstFit>
    </Button>
  );
  return (
    // One wrapper for both texts: a second one would replace the button when it
    // is pressed, and the next key press would find no button in focus.
    <TooltipWrapper
      label={canReturn ? "Back to replay position" : label}
      side="top"
      sideOffset={4}
      align="center"
      open={isTooltipOpen}
      onOpenChange={(next) => {
        // The label only where the button shows its icon instead.
        const isCut = (labelRef.current?.offsetTop ?? 0) > 0;
        setIsTooltipOpen(next && (canReturn || isCut));
      }}
    >
      {button}
    </TooltipWrapper>
  );
}
