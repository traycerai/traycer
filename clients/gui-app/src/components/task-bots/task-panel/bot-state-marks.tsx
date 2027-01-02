import { useRef, type ReactNode, type RefObject } from "react";
import {
  FailedPing,
  FailedPingDisc,
} from "@/components/layout/tabs/side-strip/count-ping";
import {
  NeedsYouDot,
  NeedsYouLabel,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { cn } from "@/lib/utils";
import { useMarksFit, useNameFloor } from "./marks-fit";
import type { TaskBotState } from "./task-bots-model";
import {
  idleIsSaid,
  needsYouAsk,
  type BotActivityParts,
} from "./task-thread-state";

/**
 * A bot's marks, left to right: what it is doing ("Working" with the typing
 * dots, "Waiting" without, else its resting word and when), then a "Needs you"
 * label while it waits on the person, then "Slack paused" while that service
 * holds its messages back, then the red ping while a failure is unread.
 * "Needs you" and the ping stand for "Idle", which says nothing more beside
 * either.
 *
 * One rule for every surface when space runs short. The activity's word is
 * never cut. The resting time goes first, then the labels fold to dots,
 * keeping their words for a screen reader. The ping stays the same size.
 * The marks never get narrower than the word and the glyphs, so a
 * name beside them gives up its space only after that; where a name shares
 * their line, the surface keeps it a readable floor.
 *
 * What a bot asks is the label's tooltip and, for a screen reader, part of
 * the label's own text, so it needs no action of its own. In a Bots panel
 * row, whose name covers the row, the row's own tooltip says it instead.
 */
export function BotStateMarks(props: {
  readonly state: Pick<TaskBotState, "activity" | "needsYou" | "failed">;
  /** The activity's word and when, as the surface says them. */
  readonly activity: BotActivityParts;
  /** The service that holds the bot's messages back, by name; else null. */
  readonly pausedService: string | null;
  readonly className: string | undefined;
}): ReactNode {
  const { state, activity } = props;
  const paused =
    props.pausedService === null ? null : `${props.pausedService} paused`;
  const offer = useBuyingOffer();
  const ask =
    state.needsYou === null ? null : needsYouAsk(state.needsYou, offer);
  const shown = idleIsSaid(activity, ask !== null || state.failed)
    ? null
    : activity;
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const contentKey = [
    state.activity,
    activity.word,
    activity.detail ?? "",
    ask ?? "",
    paused ?? "",
    String(state.failed),
  ].join("\n");
  const { fit, minWidth } = useMarksFit(
    { boxRef, measureRef, leadRef: null, slack: null },
    contentKey,
  );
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
      {shown === null ? null : (
        <ActivityMark
          activity={shown}
          working={state.activity === "working"}
          timeShown={fit === "full"}
        />
      )}
      {ask === null ? null : (
        <TooltipWrapper
          label={`Needs you: ${ask}`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <NeedsYouLabel
            words="Needs you"
            ask={ask}
            glyph={glyphs}
            testId="bot-needs-you-label"
          />
        </TooltipWrapper>
      )}
      {paused === null ? null : (
        <NeedsYouLabel
          words={paused}
          ask={null}
          glyph={glyphs}
          testId="bot-paused-label"
        />
      )}
      {state.failed ? <FailedPing testId="bot-failed-ping" /> : null}
      <MarksMeasure
        measureRef={measureRef}
        working={state.activity === "working"}
        activity={shown}
        needsYou={ask !== null}
        paused={paused}
        failed={state.failed}
      />
    </span>
  );
}

/** What the bot is doing, in a word, and when where the word rests. */
function ActivityMark(props: {
  readonly activity: BotActivityParts;
  readonly working: boolean;
  /** Whether the time has room; it stays for a screen reader either way. */
  readonly timeShown: boolean;
}): ReactNode {
  const { activity } = props;
  return (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1.5 whitespace-nowrap",
          activity.word === "Replied"
            ? "text-foreground"
            : "text-muted-foreground",
        )}
      >
        {props.working ? <WorkingDots /> : null}
        <span data-testid="bot-activity-word">{activity.word}</span>
      </span>
      {activity.detail === null ? null : (
        <span
          data-testid="bot-activity-time"
          className={
            props.timeShown
              ? "shrink-0 whitespace-nowrap text-muted-foreground"
              : "sr-only"
          }
        >
          {`· ${activity.detail}`}
        </span>
      )}
    </>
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
  readonly activity: BotActivityParts | null;
  readonly needsYou: boolean;
  readonly paused: string | null;
  readonly failed: boolean;
}): ReactNode {
  const { activity } = props;
  const word =
    activity === null ? null : (
      <span className="flex shrink-0 items-center gap-1.5">
        {props.working ? <WorkingDots /> : null}
        <span>{activity.word}</span>
      </span>
    );
  const time =
    activity === null || activity.detail === null ? null : (
      <span>{`· ${activity.detail}`}</span>
    );
  const amber = (words: string | null, glyph: boolean): ReactNode =>
    words === null ? null : (
      <span className="flex items-center gap-1">
        <NeedsYouDot />
        {glyph ? null : <span>{words}</span>}
      </span>
    );
  const labels = (glyph: boolean): ReactNode => (
    <>
      {amber(props.needsYou ? "Needs you" : null, glyph)}
      {amber(props.paused, glyph)}
      {props.failed ? <FailedPingDisc /> : null}
    </>
  );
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
        {labels(false)}
      </span>
      <span className={line}>
        {word}
        {labels(false)}
      </span>
      <span className={line}>
        {word}
        {labels(true)}
      </span>
    </span>
  );
}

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
  const floor = useNameFloor(ref, props.title, null);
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
