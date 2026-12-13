import { Clock } from "lucide-react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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

type BubbleMark = CourierBubbleTime | "sending" | "waiting";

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
 * A local send reserves the same room as its eventual timestamp, so the
 * text does not move on acknowledgement. Hiding times leaves delivery
 * feedback visible until the bot takes the message.
 */
export function CourierStampedBubble(props: {
  readonly side: "bot" | "person";
  readonly stamp: BubbleMark | null;
  readonly children: ReactNode;
}): ReactNode {
  const timesShown = useTimestampsShown();
  const stamp =
    typeof props.stamp === "string" ||
    (props.stamp !== null &&
      timesShown &&
      hasRenderableMessageTime(props.stamp.at))
      ? props.stamp
      : null;
  let room: string | null = null;
  if (stamp !== null) {
    room =
      typeof stamp === "string" || props.side === "person"
        ? courierWidestClockLabel()
        : stamp.label;
  }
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
      data-courier-stamp-frame={stamp !== null ? "" : undefined}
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
        className={stamp === "sending" ? "opacity-55" : undefined}
      >
        {props.children}
      </div>
      {stamp !== null ? <BubbleStamp side={props.side} stamp={stamp} /> : null}
    </div>
  );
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
  readonly stamp: BubbleMark;
}): ReactNode {
  return (
    <span
      data-testid="courier-bubble-stamp"
      data-courier-bubble-stamp=""
      className={cn("text-ui-xs tabular-nums", STAMP_TONE[props.side])}
    >
      {stampContent(props.stamp)}
    </span>
  );
}

function stampContent(stamp: BubbleMark): ReactNode {
  if (stamp === "sending") return <span aria-hidden="true">Sending…</span>;
  if (stamp === "waiting") {
    return (
      <TooltipWrapper
        label="Your message was sent. The bot hasn’t picked it up yet."
        side="top"
        align="end"
        sideOffset={6}
      >
        <span aria-hidden="true" className="inline-flex items-center gap-1">
          <Clock aria-hidden className="size-3" />
          Waiting
        </span>
      </TooltipWrapper>
    );
  }
  return <time dateTime={new Date(stamp.at).toISOString()}>{stamp.label}</time>;
}
