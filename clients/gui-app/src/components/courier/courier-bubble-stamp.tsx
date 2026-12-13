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
 */
export function CourierStampedBubble(props: {
  readonly side: "bot" | "person";
  readonly time: CourierBubbleTime | null;
  readonly faded: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { time } = props;
  const timesShown = useTimestampsShown();
  const stamped =
    time !== null && timesShown && hasRenderableMessageTime(time.at);
  const room = stamped ? roomLabel(props.side, time) : null;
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
      {stamped ? <BubbleStamp side={props.side} time={time} /> : null}
    </div>
  );
}

/**
 * The label the last line of text keeps room for: on the person's side the
 * widest clock this device writes, so the room holds whichever time the
 * message reads, the device's at send or the host's once stored; on the
 * bot's, whose times do not change, its own.
 */
function roomLabel(side: "bot" | "person", time: CourierBubbleTime): string {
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
  readonly time: CourierBubbleTime;
}): ReactNode {
  return (
    <span
      data-testid="courier-bubble-stamp"
      data-courier-bubble-stamp=""
      className={cn("text-ui-xs tabular-nums", STAMP_TONE[props.side])}
    >
      <time dateTime={new Date(props.time.at).toISOString()}>
        {props.time.label}
      </time>
    </span>
  );
}
