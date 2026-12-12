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
 * What a bubble's corner reads: the time it was sent, or, while the person's
 * message is not with the model yet, its status in the time's place. A short
 * status keeps the clock's room; `waiting` - the host has the message and the
 * bot has not taken it - names the bot, and keeps room of its own, as wide as
 * it reads up to the bubble's width, until the bot takes the message.
 */
export type CourierBubbleMark =
  | { readonly kind: "time"; readonly time: CourierBubbleTime }
  | { readonly kind: "status"; readonly label: string }
  | { readonly kind: "waiting"; readonly label: string };

/**
 * The least room the person's bubble keeps for its corner, as wide as the
 * widest status it shows there ("Setting up…", 5.3em in the app's type) with
 * a margin for a fallback face.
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
 * The person's bubble keeps the room of any clock this device writes while
 * its corner reads the time or a short status ("Sending…", "Setting up…"), so
 * its row keeps its height when that status gives way to the time. A message
 * waiting for the bot keeps room for its own label instead, up to the
 * bubble's width, so its bubble can change size once when the bot takes it.
 * The Layout setting that hides message times hides the time, not a status:
 * with it, a message keeps room for its status while it waits and none once
 * the bot has it. The content is drawn fainter until the host has the message
 * (`faded`).
 * The time is a `<time>` naming the full instant, after the text in reading
 * order.
 */
export function CourierStampedBubble(props: {
  readonly side: "bot" | "person";
  readonly mark: CourierBubbleMark | null;
  readonly faded: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { mark } = props;
  const timesShown = useTimestampsShown();
  const stamped =
    mark !== null &&
    (mark.kind !== "time" ||
      (timesShown && hasRenderableMessageTime(mark.time.at)));
  const room = stamped ? roomLabel(props.side, mark, timesShown) : null;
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
      {stamped ? <BubbleStamp side={props.side} mark={mark} /> : null}
    </div>
  );
}

/**
 * The label the last line of text keeps room for: on the person's side the
 * widest clock this device writes, whatever the corner reads now, and on the
 * bot's, whose times do not change, its own. With times hidden only a status
 * is drawn, and the room is its own; a waiting status's room is always its
 * own, and goes back to the clock's when the bot takes the message.
 */
function roomLabel(
  side: "bot" | "person",
  mark: CourierBubbleMark,
  timesShown: boolean,
): string {
  if (mark.kind === "waiting") return mark.label;
  if (!timesShown && mark.kind === "status") return mark.label;
  if (side === "person" || mark.kind === "status") {
    return courierWidestClockLabel();
  }
  return mark.time.label;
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
  readonly mark: CourierBubbleMark;
}): ReactNode {
  const { mark } = props;
  return (
    <span
      data-testid="courier-bubble-stamp"
      data-courier-bubble-stamp=""
      className={cn("text-ui-xs tabular-nums", STAMP_TONE[props.side])}
    >
      {mark.kind === "time" ? (
        <time dateTime={new Date(mark.time.at).toISOString()}>
          {mark.time.label}
        </time>
      ) : (
        <span className="min-w-0 truncate">{mark.label}</span>
      )}
    </span>
  );
}
