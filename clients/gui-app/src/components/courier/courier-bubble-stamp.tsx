import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { CourierBubbleTime } from "@/components/courier/courier-thread-marks";
import {
  courierClockLabel,
  courierWidestClockLabel,
  useCourierBubbleTimeLabel,
} from "@/components/courier/courier-time-label";
import { CourierWaitingBar } from "@/components/courier/courier-waiting-bar";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import {
  formatFullTimestamp,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import "./courier-bubble-stamp.css";

/**
 * The least room the person's bubble keeps for its time, in the time's own
 * em: wider than "59 minutes ago" in both this app's typeface and the fallback
 * font (9.07em in the fallback), so the room does not change when the app's
 * typeface replaces the fallback nor as a recent message ages from "Just now"
 * through "59 minutes ago". A day-and-clock label (or another locale's wider
 * label) is wider and widens the room to itself, so the width can still change
 * at the hour mark and at midnight.
 */
const PERSON_STAMP_MIN = "9.2em";
const WIDEST_RELATIVE_LABEL = "59 minutes ago";

/**
 * A dated stamp can shrink by 30px as the chat font arrives. Keep room for
 * a full date and clock ("Dec 31, 2026 at 12:59 PM" takes 15.1em including
 * padding in the fallback), with a margin for the reply's last word, which
 * can narrow too. Cap the minimum at the available width in nested text.
 */
function stampMinimum(side: "bot" | "person", room: string): string {
  if (side === "person") return PERSON_STAMP_MIN;
  return room.includes(" at ") ? "min(17em, 100%)" : "0";
}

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
 * the message is sent, stored and taken. Its bubble keeps at least
 * `PERSON_STAMP_MIN` (covering "59 minutes ago" in both typefaces), and for a
 * day-and-clock time the room of that day with the widest clock this device
 * writes, on the last line of text and on the time's own line alike — so the
 * width stays fixed across the font swap and within each range, while it can
 * still change at the hour mark and at midnight. The Layout setting that hides message times
 * hides the corner, which then keeps no room. The content is drawn fainter
 * until the host has the message (`faded`).
 * The time is a `<time>` naming the full instant, after the text in reading
 * order.
 *
 * One exception to a corner without a status: a person's message the host
 * holds and the bot has not taken shows a small travelling bar in place of
 * its time (`waiting`), whatever holds it, and its time once the bot has it.
 * While the bar is shown with times on, the bubble keeps the relative room
 * (`WIDEST_RELATIVE_LABEL`) whatever `createdAt` the queued row carries, so
 * nothing moves between sending, waiting and taken. With times hidden the
 * corner shows only while the bar does, in the room of the word "Waiting".
 * Where a step can be taken for the message, the bar is a button that opens it.
 */
export function CourierStampedBubble(props: {
  readonly side: "bot" | "person";
  readonly time: CourierBubbleTime | null;
  readonly faded: boolean;
  /** The waiting bar in place of the time, or `null` for a message the bot has. */
  readonly waiting: CourierBubbleWaiting | null;
  readonly children: ReactNode;
}): ReactNode {
  const timesShown = useTimestampsShown();
  const time =
    props.time !== null && timesShown && hasRenderableMessageTime(props.time.at)
      ? props.time
      : null;
  const liveLabel = useCourierBubbleTimeLabel(time === null ? null : time.at);
  const stamped = time !== null || props.waiting !== null;
  const room = stamped
    ? roomLabel(props.side, time, liveLabel, props.waiting)
    : null;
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
              "--courier-stamp-min": stampMinimum(props.side, room),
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
          label={liveLabel}
          waiting={props.waiting}
        />
      ) : null}
    </div>
  );
}

/**
 * A message the bot has not taken. `step` is what a tap on its waiting bar
 * leads to, or `null` where nothing can be done for it now.
 */
export interface CourierBubbleWaiting {
  readonly step: CourierWaitingStep | null;
}

/** The step a tap on the waiting bar opens, named by `label`. */
export interface CourierWaitingStep {
  /** The button's name and tooltip, such as "Waiting. Send now". */
  readonly label: string;
  /** A request about the message is on its way: a tap does nothing. */
  readonly pending: boolean;
  readonly onOpen: () => void;
}

const WAITING_LABEL = "Waiting";
/**
 * The label the last line of text keeps room for: on the person's side
 * `WIDEST_RELATIVE_LABEL` while `waiting` draws the bar in place of a time
 * (whatever `createdAt` the queued row carries) and for any relative time, or
 * the day with the widest clock this device writes once a day-and-clock time
 * is drawn. The bot keeps its current label. With times hidden only the
 * waiting bar draws a corner, in the room of the word it stands for.
 */
function roomLabel(
  side: "bot" | "person",
  time: CourierBubbleTime | null,
  liveLabel: string | null,
  waiting: CourierBubbleWaiting | null,
): string {
  if (time === null || liveLabel === null) return WAITING_LABEL;
  if (side === "person" && waiting !== null) return WIDEST_RELATIVE_LABEL;
  return clockRoom(side, time.at, liveLabel);
}

function clockRoom(side: "bot" | "person", at: number, label: string): string {
  if (side === "bot") return label;
  const clock = courierClockLabel(at);
  if (label.endsWith(` at ${clock}`)) {
    return `${label.slice(0, -clock.length)}${courierWidestClockLabel()}`;
  }
  return WIDEST_RELATIVE_LABEL;
}

/** How far down `courier-bubble-stamp.css` writes the copy. */
const COPY_DEPTH = 9;

/**
 * Whether the content's last line ends on the copy: some element on its chain
 * of last children is one `courier-bubble-stamp.css` writes it on. Told from
 * the elements, as asking for a computed `::after` would have the engine work
 * out the styles of a page still being built, once for each bubble.
 */
function endsOnCopy(body: HTMLElement): boolean {
  let element = body.lastElementChild;
  for (let depth = 1; depth <= COPY_DEPTH && element !== null; depth += 1) {
    if (takesCopy(element)) return true;
    element = element.lastElementChild;
  }
  return false;
}

/**
 * The stylesheet's endings, for an element that is its parent's last: change
 * the two together. `browser-tests/courier-bubble-stamp-ending.spec.ts` holds
 * them to each other.
 */
function takesCopy(element: Element): boolean {
  if (element.hasAttribute("data-courier-stamp-text")) return true;
  switch (element.localName) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return true;
    case "p":
      return element.parentElement?.localName !== "blockquote";
    case "li":
      return !endsOnOneOf(element, ["p", "ul", "ol", "blockquote"]);
    case "blockquote":
      return !endsOnOneOf(element, ["ul", "ol", "blockquote"]);
    default:
      return false;
  }
}

function endsOnOneOf(element: Element, names: readonly string[]): boolean {
  const last = element.lastElementChild;
  return last !== null && names.includes(last.localName);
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
  readonly label: string | null;
  readonly waiting: CourierBubbleWaiting | null;
}): ReactNode {
  const { time, label, waiting } = props;
  return (
    <span
      data-testid="courier-bubble-stamp"
      data-courier-bubble-stamp=""
      className={cn("text-ui-xs tabular-nums", STAMP_TONE[props.side])}
    >
      <span>
        {waiting !== null ? <WaitingWord waiting={waiting} /> : null}
        {waiting === null && time !== null && label !== null ? (
          <TooltipWrapper
            label={formatFullTimestamp(time.at)}
            side="top"
            sideOffset={6}
            align="end"
          >
            <time dateTime={new Date(time.at).toISOString()}>{label}</time>
          </TooltipWrapper>
        ) : null}
      </span>
    </span>
  );
}

/**
 * The time under a bot run that ends on a card rather than a bubble. Its own
 * leaf so only stamps whose relative label changes re-render on the 60s tick.
 */
export function CourierCardRunTime(props: {
  readonly time: CourierBubbleTime;
  readonly className: string;
}): ReactNode {
  const label = useCourierBubbleTimeLabel(props.time.at);
  if (label === null || !hasRenderableMessageTime(props.time.at)) return null;
  return (
    <span className={props.className}>
      <TooltipWrapper
        label={formatFullTimestamp(props.time.at)}
        side="top"
        sideOffset={6}
        align="start"
      >
        <time dateTime={new Date(props.time.at).toISOString()}>{label}</time>
      </TooltipWrapper>
    </span>
  );
}

/**
 * The waiting bar: named "Waiting" by its tooltip where nothing can be done
 * for the message now, and hidden from assistive technology, which reads the
 * row's own status line; else the button.
 */
function WaitingWord(props: {
  readonly waiting: CourierBubbleWaiting;
}): ReactNode {
  const { step } = props.waiting;
  if (step === null) {
    return (
      <TooltipWrapper
        label={WAITING_LABEL}
        side="top"
        sideOffset={6}
        align="end"
      >
        <span aria-hidden data-testid="courier-waiting">
          <CourierWaitingBar />
        </span>
      </TooltipWrapper>
    );
  }
  return <WaitingButton step={step} />;
}

/**
 * The waiting bar as a button, on the time's own line so it fits the room
 * kept for it, with a hit area larger than the bar that takes no room. It
 * grows sideways and down only: Show more sits just above the time. On a
 * touch screen the button's own box is the larger area
 * (`courier-bubble-stamp.css`), so a tap near its edge is the button's and
 * not the next message's; its focus ring stays on the bar. A tap opens the
 * question its name says; it does not select the bubble. While a request
 * about the message is on its way it is drawn fainter and a tap does nothing.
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
        data-courier-waiting-send=""
        aria-haspopup="dialog"
        aria-label={step.label}
        aria-disabled={step.pending || undefined}
        aria-busy={step.pending || undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!step.pending) step.onOpen();
        }}
        className={cn(
          "group/waiting relative focus-visible:outline-none after:absolute after:-inset-x-1.5 after:top-0 after:-bottom-2.5 after:content-['']",
          step.pending ? "cursor-default opacity-55" : "cursor-pointer",
        )}
      >
        <span className="inline-flex rounded-full align-middle group-focus-visible/waiting:ring-2 group-focus-visible/waiting:ring-ring">
          <CourierWaitingBar />
        </span>
      </button>
    </TooltipWrapper>
  );
}
