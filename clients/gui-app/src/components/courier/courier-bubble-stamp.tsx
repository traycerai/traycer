import type { CSSProperties, ReactNode } from "react";
import type { CourierBubbleTime } from "@/components/courier/courier-thread-marks";
import { useTimestampDrawn } from "@/components/chat/use-timestamp-drawn";
import { cn } from "@/lib/utils";
import "./courier-bubble-stamp.css";

/**
 * What a bubble's corner reads: the time it was sent, or, while the person's
 * message is not with the model yet, its status in the time's place, with the
 * time it will show once it is, where it is known.
 */
export type CourierBubbleMark =
  | { readonly kind: "time"; readonly time: CourierBubbleTime }
  | {
      readonly kind: "status";
      readonly label: string;
      readonly time: CourierBubbleTime | null;
    };

/**
 * The least room the person's bubble keeps for its corner, as wide as the
 * widest status it shows there ("Setting up…", 5.3em in the app's type) with
 * a margin for a fallback face. A status and the time after it then take the
 * same room, so the swap moves no line.
 */
const PERSON_STAMP_MIN = "5.75em";

/**
 * A bubble's content with its time in the bubble's bottom-right corner, in
 * small type. The time shares the last line of text when the line has room for
 * it and takes a short line of its own inside the bubble when it does not, or
 * when the content ends on something other than text: a code block, a table,
 * images. `courier-bubble-stamp.css` holds how: the last line of text ends on
 * a hidden copy of the label, so it wraps as the label would.
 *
 * The Layout setting that hides message times hides it; a status shows
 * whatever that setting says, as the transcript's sender line does. The time
 * is a `<time>` naming the full instant, after the text in reading order.
 * `faded` draws the content fainter, as the person's message is until the
 * host accepts it, and leaves the corner at full strength.
 */
export function CourierStampedBubble(props: {
  readonly side: "bot" | "person";
  readonly mark: CourierBubbleMark | null;
  readonly faded: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { mark } = props;
  // `NaN` names no instant: a status is drawn whatever the setting says.
  const timeDrawn = useTimestampDrawn(
    mark?.kind === "time" ? mark.time.at : Number.NaN,
  );
  const stamped = mark !== null && (mark.kind === "status" || timeDrawn);
  // The same elements with or without a stamp, so the content is never
  // remounted when one comes or goes.
  return (
    <div
      data-courier-stamp-frame={stamped ? "" : undefined}
      className="relative"
      style={
        stamped
          ? ({
              "--courier-stamp": JSON.stringify(roomLabel(mark)),
              // The person's side keeps room for its widest status as well.
              "--courier-stamp-min":
                props.side === "person" ? PERSON_STAMP_MIN : "0",
            } as CSSProperties)
          : undefined
      }
    >
      <div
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
 * The label the last line of text keeps room for: the time's, the one a
 * status gives way to included, so the swap keeps the room.
 */
function roomLabel(mark: CourierBubbleMark): string {
  if (mark.kind === "time") return mark.time.label;
  return mark.time?.label ?? mark.label;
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
        mark.label
      )}
    </span>
  );
}
