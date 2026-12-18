import type { CSSProperties, ReactNode, Ref } from "react";
import { COURIER_STRIP_ROOM } from "@/components/courier/courier-strip-room";
import { useCourierTouchLine } from "@/components/courier/use-courier-touch-line";
import { cn } from "@/lib/utils";
import {
  COURIER_TAP_RING,
  courierBubbleTabIndex,
} from "@/components/courier/use-courier-touch-line";

/**
 * The two sides of a bot's conversation: the bot's is a hairline on the
 * chat's own ground with no fill, the person's a fill with no line. The fill
 * is an alpha of the foreground so it keeps its weight on every surface. It
 * is lighter in a light theme, where a stronger one takes the text on it
 * under 4.5:1 in a preset whose text is already near that on its ground.
 */
export const COURIER_BOT_OUTLINE = "border border-input";

/**
 * The bot's bubble's corner. The next steps that stand under a bubble, outside
 * it, take it too, so the bubble and its steps are one family of shapes.
 */
export const COURIER_BOT_CORNER = "rounded-4xl";

/**
 * The bot's bubble: its corner, its outline and its inset. A message and a
 * request the agent raises are both drawn in it. Anything with a corner of its
 * own inside one (a control, an option, a command) is `rounded-sm`: the
 * bubble's 4xl less its py-3 inset, so the corners stay concentric.
 *
 * A template, not `cn()`: an exported call trips the lint's denied
 * only-export-components rule, and these parts never conflict.
 */
export const COURIER_BOT_BUBBLE = `${COURIER_BOT_CORNER} ${COURIER_BOT_OUTLINE} px-4 py-3`;
export const COURIER_PERSON_FILL = "bg-foreground/6 dark:bg-foreground/12";

/**
 * A bubble's widest, off a touch screen, where its actions stand beside it:
 * the room the widest strip needs (`--courier-strip-room`, set from
 * `COURIER_STRIP_ROOM` on the bubble) is kept free in its column, down
 * to a 13rem reading width, and the bubble never exceeds its own cap (a share
 * of the column). It is the same from the first paint whatever shows, so the
 * actions showing never moves anything: room for every button a strip may
 * hold (`COURIER_STRIP_MOST_BUTTONS`), whether the message offers React or
 * Edit at the moment or not.
 */
export const COURIER_BOT_BUBBLE_WIDTH =
  "max-w-[min(100%,max(13rem,calc(100%_-_var(--courier-strip-room))))]";
export const COURIER_PERSON_BUBBLE_WIDTH =
  "max-w-[min(86%,max(13rem,calc(100%_-_var(--courier-strip-room))))]";

/**
 * The bot's message bubble, on the left. A `focusable` one takes focus from a
 * click or tap, so a key can move on from it, and from Tab only on a touch
 * screen (`courierBubbleTabIndex`). With a mouse only a key's focus shows its
 * actions, so a click leaves nothing showing once the pointer goes.
 *
 * Its text is set closer than the transcript's prose, and its inline code is
 * a tint inside the sentence (`[data-courier-bubble]` in `index.css`). The
 * chat's column is its measure: a long reply reaches the column's edge rather
 * than stopping at prose's own line cap, less the room the bot's actions stand
 * in beside its bubbles where they do (`besideActions`), which the greeting
 * keeps too so it is no wider than the bubbles under it. A bubble that
 * `fills` takes the whole width of the box it stands in instead of its
 * text's: over next steps, so the bubble and its steps are one width.
 */
export function CourierBotBubble(props: {
  readonly ref: Ref<HTMLDivElement> | null;
  readonly focusable: boolean;
  readonly besideActions: boolean;
  readonly fills: boolean;
  readonly children: ReactNode;
}) {
  const { ref, focusable, besideActions, fills, children } = props;
  const touch = useCourierTouchLine();
  return (
    <div
      ref={ref}
      data-courier-bubble=""
      data-courier-highlight-surface="bot"
      data-courier-bubble-box={focusable ? "" : undefined}
      tabIndex={focusable ? courierBubbleTabIndex(touch) : undefined}
      style={{ "--courier-strip-room": COURIER_STRIP_ROOM } as CSSProperties}
      className={cn(
        "relative min-w-0 outline-none [--md-block-measure:none] [overflow-wrap:anywhere] [&_.prose]:leading-normal [&_.prose_:is(p,ul,ol)]:my-2",
        fills ? "w-full" : "w-fit",
        besideActions ? COURIER_BOT_BUBBLE_WIDTH : "max-w-full",
        COURIER_BOT_BUBBLE,
        // The outline brightens while the bubble's actions show, as
        // `SHOWN_WHILE_POINTED` in courier-bubble-actions.tsx decides.
        focusable &&
          cn(
            "transition-colors pointer-fine:not-in-[[data-courier-menu-open]]:hover:border-foreground/25 pointer-fine:focus-visible:border-foreground/25",
            "pointer-fine:not-in-[[data-courier-menu-open]]:group-has-[[data-courier-line]:hover]/courier-bubble:border-foreground/25 pointer-fine:group-has-[[data-courier-line]_:focus-visible]/courier-bubble:border-foreground/25 pointer-fine:group-has-[[data-courier-line]_[data-state=open]]/courier-bubble:border-foreground/25",
            "pointer-fine:not-in-[[data-courier-menu-open]]:in-[[data-courier-row-box]:hover]:border-foreground/25",
            COURIER_TAP_RING,
          ),
      )}
    >
      {children}
    </div>
  );
}
