import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { CourierBubbleTime } from "@/components/courier/courier-thread-marks";
import { courierWidestClockLabel } from "@/components/courier/courier-time-label";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import { hasRenderableMessageTime } from "@/lib/relative-time";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import "./courier-bubble-stamp.css";

/**
 * The least room the person's bubble keeps for its time, in the time's own
 * em: wider than the widest clock the app's typeface writes in this app's
 * locales, so the room does not change when that typeface replaces a
 * fallback one, whose clock is a different width. A label wider than this
 * (another locale's) widens the room to itself.
 */
const PERSON_STAMP_MIN = "5.75em";

/**
 * A bubble's content with its time in the bubble's bottom-right corner, in
 * small type. The time shares the last line of text when the line has room for
 * it and takes a short line of its own inside the bubble when it does not, or
 * when the content ends on anything but a line of text: a code block, a table,
 * images, a list deeper than the room is kept in. `courier-bubble-stamp.css`
 * holds how: the last line of text ends on a hidden copy of the label, so it
 * wraps as the label would, and the time sits over that copy only where the
 * copy is found drawn.
 *
 * The bot's and the person's bubbles draw it the same way, each with its own
 * time from the first paint. The person's corner never reads a status: a
 * message on its way shows its time too, so nothing in the corner changes as
 * the message is sent, stored and taken. Its bubble keeps the room of the
 * widest clock this device writes, and at least `PERSON_STAMP_MIN`, on the
 * last line of text and on the time's own line alike, so neither a time that
 * moves to the host's stored one, a new minute, nor the app's typeface
 * replacing a fallback one changes the room. The Layout setting that hides message times
 * hides the corner, which then keeps no room. The content is drawn fainter
 * until the host has the message (`faded`).
 * The time is a `<time>` naming the full instant, after the text in reading
 * order.
 *
 * One exception to a corner without a status: a person's message the host
 * holds and the bot has not taken reads "Waiting" before its time
 * (`waiting`), whatever holds it. Where the message waits for the running
 * turn to end, the word is a button that asks whether to end the turn. It
 * shows with message times hidden too. The room grows by it from the moment
 * the message is sent (`waitingRoom`), and the word's place stays, empty,
 * after the bot takes it, so neither its coming nor its going moves a line.
 */
export function CourierStampedBubble(props: {
  readonly side: "bot" | "person";
  readonly time: CourierBubbleTime | null;
  readonly faded: boolean;
  /** "Waiting" before the time, or `null` for a message the bot has. */
  readonly waiting: CourierBubbleWaiting | null;
  /**
   * Keeps the room "Waiting" takes whether or not it shows, so the word's
   * coming or going moves no line of the text.
   */
  readonly waitingRoom: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const timesShown = useTimestampsShown();
  const time =
    props.time !== null && timesShown && hasRenderableMessageTime(props.time.at)
      ? props.time
      : null;
  const waitingRoom = props.waiting !== null || props.waitingRoom;
  const stamped = time !== null || waitingRoom;
  const room = stamped ? roomLabel(props.side, time, waitingRoom) : null;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // Whether the copy is drawn on the last line decides where the time goes,
  // read from the content as drawn, so an ending the copy does not reach
  // leaves the time on its own line. Only the content's shape changes it.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const body = bodyRef.current;
    if (room === null || frame === null || body === null) return;
    const place = (): void => {
      frame.toggleAttribute("data-courier-stamp-inline", endsOnCopy(body));
    };
    place();
    const observer = new MutationObserver(place);
    observer.observe(body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      frame.removeAttribute("data-courier-stamp-inline");
    };
  }, [room]);
  // The same elements with or without a stamp, so the content is never
  // remounted when one comes or goes.
  return (
    <div
      ref={frameRef}
      data-courier-stamp-frame={stamped ? "" : undefined}
      className="relative"
      style={
        room === null
          ? undefined
          : ({
              "--courier-stamp": JSON.stringify(room),
              "--courier-stamp-min":
                props.side === "person" ? PERSON_STAMP_MIN : "0",
            } as CSSProperties)
      }
    >
      <div
        ref={bodyRef}
        data-courier-stamp-body=""
        className={props.faded ? "opacity-55" : undefined}
      >
        {props.children}
      </div>
      {stamped ? (
        <BubbleStamp
          side={props.side}
          time={time}
          waiting={props.waiting}
          waitingRoom={waitingRoom}
        />
      ) : null}
    </div>
  );
}

/**
 * A message the bot has not taken. `step` is what a tap on "Waiting" leads
 * to, or `null` where nothing can be done for it now, and the word is text.
 */
export interface CourierBubbleWaiting {
  readonly step: CourierWaitingStep | null;
}

/** The step a tap on "Waiting" opens, named by `label`. */
export interface CourierWaitingStep {
  /** The button's name and tooltip, such as "Waiting. Send now". */
  readonly label: string;
  /** A request about the message is on its way: a tap does nothing. */
  readonly pending: boolean;
  readonly onOpen: () => void;
}

const WAITING_LABEL = "Waiting";
const WAITING_SEPARATOR = " · ";

/**
 * The label the last line of text keeps room for: on the person's side the
 * widest clock this device writes, so the room holds whichever time the
 * message reads, the device's at send or the host's once stored; on the
 * bot's, whose times do not change, its own. "Waiting" goes before it.
 */
function roomLabel(
  side: "bot" | "person",
  time: CourierBubbleTime | null,
  waiting: boolean,
): string {
  const clock = time === null ? null : clockRoom(side, time);
  if (!waiting) return clock ?? "";
  return clock === null
    ? WAITING_LABEL
    : `${WAITING_LABEL}${WAITING_SEPARATOR}${clock}`;
}

function clockRoom(side: "bot" | "person", time: CourierBubbleTime): string {
  return side === "person" ? courierWidestClockLabel() : time.label;
}

/**
 * Whether the content's last line ends on the copy: some element on its chain
 * of last children carries it, which only the copy marks with empty
 * alternative text.
 */
function endsOnCopy(body: HTMLElement): boolean {
  for (
    let element = body.lastElementChild;
    element !== null;
    element = element.lastElementChild
  ) {
    if (getComputedStyle(element, "::after").content.endsWith(' / ""')) {
      return true;
    }
  }
  return false;
}

/**
 * The stamp's colour on each side's bubble: the muted colour on the bot's,
 * which has the chat's ground behind it, and the text's own colour on the
 * person's fill, where the muted colour falls under 4.5:1 in several themes.
 */
const STAMP_TONE = {
  bot: "text-muted-foreground",
  person: "text-foreground",
} as const;

function BubbleStamp(props: {
  readonly side: "bot" | "person";
  readonly time: CourierBubbleTime | null;
  readonly waiting: CourierBubbleWaiting | null;
  /** Keeps the word's place, hidden while `waiting` is `null`. */
  readonly waitingRoom: boolean;
}): ReactNode {
  const { time, waiting, waitingRoom } = props;
  return (
    <span
      data-testid="courier-bubble-stamp"
      data-courier-bubble-stamp=""
      className={cn("text-ui-xs tabular-nums", STAMP_TONE[props.side])}
    >
      <span>
        {waitingRoom ? <WaitingWord waiting={waiting} /> : null}
        {waitingRoom && time !== null ? (
          <span aria-hidden className={cn(waiting === null && "invisible")}>
            {WAITING_SEPARATOR}
          </span>
        ) : null}
        {time === null ? null : (
          <time dateTime={new Date(time.at).toISOString()}>{time.label}</time>
        )}
      </span>
    </span>
  );
}

/**
 * "Waiting": hidden while the message is not waiting, its place kept; text
 * where nothing can be done for it now; else the button.
 */
function WaitingWord(props: {
  readonly waiting: CourierBubbleWaiting | null;
}): ReactNode {
  const { waiting } = props;
  if (waiting === null) {
    return <span className="invisible">{WAITING_LABEL}</span>;
  }
  if (waiting.step === null) {
    return <span data-testid="courier-waiting">{WAITING_LABEL}</span>;
  }
  return <WaitingButton step={waiting.step} />;
}

/**
 * "Waiting", in the time's own type so it fits the room kept for it, with a
 * hit area larger than the word that takes no room: 44px tall on a touch
 * screen. It grows sideways and down only: Show more sits just above the
 * time. A tap opens the question its name says; it does not select the
 * bubble. While a request about the message is on its way it is drawn
 * fainter and a tap does nothing.
 */
function WaitingButton(props: {
  readonly step: CourierWaitingStep;
}): ReactNode {
  const { step } = props;
  return (
    <TooltipWrapper label={step.label} side="top" sideOffset={6} align="end">
      <button
        type="button"
        data-testid="courier-waiting-send"
        aria-haspopup="dialog"
        aria-label={step.label}
        aria-disabled={step.pending || undefined}
        aria-busy={step.pending || undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!step.pending) step.onOpen();
        }}
        className={cn(
          "relative underline decoration-dotted underline-offset-2 focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none after:absolute after:-inset-x-1.5 after:top-0 after:-bottom-2.5 after:content-[''] pointer-coarse:after:bottom-auto pointer-coarse:after:h-11",
          step.pending
            ? "cursor-default opacity-55"
            : "cursor-pointer hover:decoration-solid",
        )}
      >
        {WAITING_LABEL}
      </button>
    </TooltipWrapper>
  );
}
