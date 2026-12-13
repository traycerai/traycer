import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { SideTabFailedChip } from "@/components/layout/tabs/side-strip/side-tab-failed-chip";
import { Badge } from "@/components/ui/badge";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { TaskBotState } from "./task-bots-model";
import { needsYouAsk, type BotActivityParts } from "./task-thread-state";

/**
 * How much of the marks the space they have holds: everything, everything
 * but the resting time, or the labels as their glyphs alone.
 */
type MarksFit = "full" | "no-time" | "glyphs";

/**
 * A bot's three marks, left to right: what it is doing ("Working" with the
 * typing dots, "Waiting" without, else its resting word and when), then a
 * "Needs you" label while it waits on the person, then the Failed chip while
 * a failure is unread. Any of the labels shows beside any activity. No count
 * anywhere.
 *
 * One rule for every surface when space runs short. The activity's word is
 * never cut. The resting time goes first, then the labels fold to their
 * glyphs (the dot, the failure icon), each keeping its words for a screen
 * reader. The marks never get narrower than the word and the glyphs, so a
 * name beside them gives up its space only after that; where a name shares
 * their line, the surface keeps it a readable floor.
 *
 * What a bot asks is the label's tooltip and, for a screen reader, part of
 * the label's own text, so it needs no action of its own. In a Bots panel
 * row, whose name covers the row, the row's own tooltip says it instead.
 */
export function BotStateMarks(props: {
  readonly state: TaskBotState;
  /** The activity's word and when, as the surface says them. */
  readonly activity: BotActivityParts;
  readonly className: string | undefined;
}): ReactNode {
  const { state, activity } = props;
  const ask = state.needsYou === null ? null : needsYouAsk(state.needsYou);
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const contentKey = [
    state.activity,
    activity.word,
    activity.detail ?? "",
    ask ?? "",
    String(state.failed),
  ].join("\n");
  const { fit, minWidth } = useMarksFit(boxRef, measureRef, contentKey);
  const glyphs = fit === "glyphs";
  return (
    <span
      ref={boxRef}
      data-testid="bot-state-marks"
      data-bot-activity={state.activity}
      data-marks-fit={fit}
      className={cn(
        "relative flex min-w-0 items-center gap-1.5 overflow-hidden text-ui-xs",
        props.className,
      )}
      style={minWidth === null ? undefined : { minWidth }}
    >
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
        {state.activity === "working" ? <WorkingDots /> : null}
        <span data-testid="bot-activity-word">{activity.word}</span>
      </span>
      {activity.detail === null ? null : (
        <span
          data-testid="bot-activity-time"
          className={
            fit === "full"
              ? "shrink-0 whitespace-nowrap text-muted-foreground"
              : "sr-only"
          }
        >
          {`· ${activity.detail}`}
        </span>
      )}
      {ask === null ? null : (
        <TooltipWrapper
          label={`Needs you: ${ask}`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span
            data-testid="bot-needs-you-label"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap text-warning-foreground"
          >
            <NeedsYouDot />
            <span className={glyphs ? "sr-only" : undefined}>Needs you</span>
            <span className="sr-only">{`: ${ask}`}</span>
          </span>
        </TooltipWrapper>
      )}
      {state.failed ? <FailedMark glyph={glyphs} /> : null}
      <MarksMeasure
        measureRef={measureRef}
        working={state.activity === "working"}
        activity={activity}
        needsYou={ask !== null}
        failed={state.failed}
      />
    </span>
  );
}

/** The Failed chip, or folded to the failure icon with its word kept unseen. */
function FailedMark(props: { readonly glyph: boolean }): ReactNode {
  if (!props.glyph) {
    return (
      <span className="flex shrink-0">
        <SideTabFailedChip />
      </span>
    );
  }
  return (
    <span data-testid="bot-failed-glyph" className="flex shrink-0">
      <FailedIcon />
      <span className="sr-only">Failed</span>
    </span>
  );
}

/**
 * The three ways the marks can be drawn, laid out out of sight and in one
 * line each, so their widths can be read: everything, everything but the
 * time, and the labels as glyphs. Never read out and never pressed.
 */
function MarksMeasure({
  measureRef,
  ...props
}: {
  readonly measureRef: RefObject<HTMLSpanElement | null>;
  readonly working: boolean;
  readonly activity: BotActivityParts;
  readonly needsYou: boolean;
  readonly failed: boolean;
}): ReactNode {
  const word = (
    <span className="flex shrink-0 items-center gap-1.5">
      {props.working ? <WorkingDots /> : null}
      <span>{props.activity.word}</span>
    </span>
  );
  const time =
    props.activity.detail === null ? null : (
      <span>{`· ${props.activity.detail}`}</span>
    );
  const needsYou = (glyph: boolean): ReactNode =>
    props.needsYou ? (
      <span className="flex items-center gap-1">
        <NeedsYouDot />
        {glyph ? null : <span>Needs you</span>}
      </span>
    ) : null;
  const failed = (glyph: boolean): ReactNode => {
    if (!props.failed) return null;
    return glyph ? (
      <span className="flex">
        <FailedIcon />
      </span>
    ) : (
      // The chip's look without its test id: this copy is only measured.
      <span className="flex">
        <Badge variant="destructive">Failed</Badge>
      </span>
    );
  };
  const line = "flex w-max items-center gap-1.5 whitespace-nowrap";
  return (
    <span
      ref={measureRef}
      aria-hidden
      inert
      className="pointer-events-none invisible absolute top-0 left-0 -z-10 flex flex-col"
    >
      <span className={line}>
        {word}
        {time}
        {needsYou(false)}
        {failed(false)}
      </span>
      <span className={line}>
        {word}
        {needsYou(false)}
        {failed(false)}
      </span>
      <span className={line}>
        {word}
        {needsYou(true)}
        {failed(true)}
      </span>
    </span>
  );
}

/**
 * Which of the three ways fits the marks' own width, and the least width they
 * hold (the word and the glyphs). Read again whenever the marks or what they
 * say change size. Where nothing is laid out (no ResizeObserver, or a width of
 * zero), everything is drawn.
 */
function useMarksFit(
  boxRef: RefObject<HTMLSpanElement | null>,
  measureRef: RefObject<HTMLSpanElement | null>,
  contentKey: string,
): { readonly fit: MarksFit; readonly minWidth: number | null } {
  const [read, setRead] = useState<{
    readonly fit: MarksFit;
    readonly minWidth: number | null;
  }>({ fit: "full", minWidth: null });
  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (
      box === null ||
      measure === null ||
      typeof ResizeObserver === "undefined"
    ) {
      return undefined;
    }
    const update = (): void => {
      const widths = Array.from(measure.children, (line) =>
        line instanceof HTMLElement ? line.offsetWidth : 0,
      );
      const full = widths.at(0) ?? 0;
      if (full === 0) return;
      const fit = marksFitFor(box.clientWidth, full, widths.at(1) ?? 0);
      const minWidth = widths.at(2) ?? null;
      setRead((previous) =>
        previous.fit === fit && previous.minWidth === minWidth
          ? previous
          : { fit, minWidth },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    observer.observe(measure);
    return () => {
      observer.disconnect();
    };
  }, [boxRef, measureRef, contentKey]);
  return read;
}

function marksFitFor(width: number, full: number, noTime: number): MarksFit {
  if (width >= full) return "full";
  if (width >= noTime) return "no-time";
  return "glyphs";
}

/** The name's floor beside the marks: 6rem, or the name's own width. */
const NAME_FLOOR_REM = 6;

/**
 * A bot's name on the line it shares with its marks, truncating at its end.
 * It keeps a readable floor, 6rem or its own full width when that is less,
 * and gives the rest of the line to the marks, which fold before it narrows.
 * A short name reserves no more than it needs. Where nothing is laid out it
 * keeps no floor.
 */
export function BotNameBesideMarks(props: {
  readonly title: string;
  readonly className: string | undefined;
}): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  const floor = useNameFloor(ref, props.title);
  return (
    <span
      ref={ref}
      data-testid="bot-name-beside-marks"
      className={cn("min-w-0 shrink truncate", props.className)}
      style={floor === null ? undefined : { minWidth: floor }}
    >
      {props.title}
    </span>
  );
}

/**
 * The least of 6rem and the full width of `ref`'s text, read again whenever
 * the element changes size or the title changes; `null` until it is laid out.
 */
function useNameFloor(
  ref: RefObject<HTMLSpanElement | null>,
  title: string,
): number | null {
  const [floor, setFloor] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const update = (): void => {
      const natural = textWidth(element);
      if (natural === 0) return;
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      const next = Math.min(natural, NAME_FLOOR_REM * rem);
      setFloor((previous) => (previous === next ? previous : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [ref, title]);
  return floor;
}

/**
 * The width the element's text takes, measured over the text itself rather
 * than its box: the box carries the floor this measure sets, so after a
 * rename from a long title to a short one its own widths would still report
 * the old floor.
 */
function textWidth(element: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(element);
  // Zero, as for anything not laid out, where ranges have no geometry.
  if (typeof range.getBoundingClientRect !== "function") return 0;
  return Math.ceil(range.getBoundingClientRect().width);
}
