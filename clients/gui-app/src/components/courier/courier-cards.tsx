import type { ReactNode, Ref } from "react";
import { FileText } from "lucide-react";
import type {
  PrChecksRollup,
  PrLightItem,
} from "@traycer/protocol/host/pr-schemas";
import { Button } from "@/components/ui/button";
import { useCourierTouchLine } from "@/components/courier/use-courier-touch-line";
import { cn } from "@/lib/utils";

/** The frame a card under a bot bubble is drawn in, on the bot's hairline. */
function CourierCard(props: {
  readonly testId: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-testid={props.testId}
      // On touch the card's buttons, many 28-32px tall, get a finger-sized
      // hit area.
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input bg-card text-ui-sm"
    >
      {props.children}
    </div>
  );
}

/** A card's main line: an icon, a title, a quiet line under it, an action. */
export function CourierCardRow(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string | null;
  readonly action: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5 px-3 py-2.5">
      <span className="flex shrink-0 text-muted-foreground">{props.icon}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-foreground">{props.title}</span>
        {props.detail === null ? null : (
          <small className="truncate text-ui-xs text-muted-foreground">
            {props.detail}
          </small>
        )}
      </div>
      {props.action}
    </div>
  );
}

/**
 * The two sides of a bot's conversation: the bot's is a hairline on the
 * chat's own ground with no fill, the person's a fill with no line. The fill
 * is an alpha of the foreground so it keeps its weight on every surface. It
 * is lighter in a light theme, where a stronger one takes the text on it
 * under 4.5:1 in a preset whose text is already near that on its ground.
 */
export const COURIER_BOT_OUTLINE = "border border-input";

/**
 * The bot's bubble: its corner, its outline and its inset. A message and a
 * request the agent raises are both drawn in it. Anything with a corner of its
 * own inside one (a control, an option, a command) is `rounded-sm`: the
 * bubble's 4xl less its py-3 inset, so the corners stay concentric.
 */
export const COURIER_BOT_BUBBLE = "rounded-4xl border border-input px-4 py-3";
export const COURIER_PERSON_FILL = "bg-foreground/6 dark:bg-foreground/12";

/**
 * A bubble with actions takes focus from a click or tap. With a mouse a key
 * reaches its actions themselves, so it is no tab stop; on a touch screen its
 * actions are drawn only for the message selected, so the bubble is the tab
 * stop a key or a switch selects it from.
 */
export function courierBubbleTabIndex(touch: boolean): 0 | -1 {
  return touch ? 0 : -1;
}

/**
 * On a touch screen: the selected message's ring, and a focus ring on a
 * bubble a key focused (a touch bubble is marked `data-space-activates`; the
 * person's is focused on its frame, around the bubble). Drawn inside the
 * edge, because a list row paints only inside its own box and a bubble can
 * start at its row's top.
 */
export const COURIER_TAP_RING = cn(
  "group-data-[courier-selected]/courier-bubble:ring-2 group-data-[courier-selected]/courier-bubble:ring-inset group-data-[courier-selected]/courier-bubble:ring-info-foreground/80",
  "data-[space-activates]:focus-visible:ring-2 data-[space-activates]:focus-visible:ring-inset data-[space-activates]:focus-visible:ring-ring",
  "in-[[data-space-activates]:focus-visible]:ring-2 in-[[data-space-activates]:focus-visible]:ring-inset in-[[data-space-activates]:focus-visible]:ring-ring",
);

/**
 * A bubble's widest, off a touch screen, where its actions stand beside it:
 * the room the strip needs (`rail`) is kept free in its column, down to a
 * 13rem reading width, and the bubble never exceeds its own cap (`share` of
 * the column). It is the same from the first paint whatever shows, so the
 * actions showing never moves anything. The bot's strip holds four 28px
 * buttons (8rem and the 1px rule with the 8px gap); the person's five, with
 * Edit, whether Edit is offered at the moment or not.
 */
const COURIER_BOT_BUBBLE_WIDTH =
  "max-w-[min(100%,max(13rem,calc(100%_-_8rem_-_1px)))]";
export const COURIER_PERSON_BUBBLE_WIDTH =
  "max-w-[min(86%,max(13rem,calc(100%_-_9.75rem_-_1px)))]";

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
 * keeps too so it is no wider than the bubbles under it.
 */
export function CourierBotBubble(props: {
  readonly ref: Ref<HTMLDivElement> | null;
  readonly focusable: boolean;
  readonly besideActions: boolean;
  readonly children: ReactNode;
}) {
  const { ref, focusable, besideActions, children } = props;
  const touch = useCourierTouchLine();
  return (
    <div
      ref={ref}
      data-courier-bubble=""
      data-courier-bubble-box={focusable ? "" : undefined}
      tabIndex={focusable ? courierBubbleTabIndex(touch) : undefined}
      className={cn(
        "w-fit min-w-0 outline-none [--md-block-measure:none] [overflow-wrap:anywhere] [&_.prose]:leading-normal [&_.prose_:is(p,ul,ol)]:my-2",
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

/**
 * A pull request this chat opened, under the turn that opened it. Open shows
 * the task's changes.
 */
export function CourierPullRequestCard(props: {
  readonly pr: PrLightItem;
  readonly onOpen: () => void;
}) {
  const { pr } = props;
  const number = pr.base === null ? null : `#${pr.base.prNumber}`;
  return (
    <CourierCard testId="courier-pull-request">
      <CourierCardRow
        icon={<FileText className="size-4" aria-hidden />}
        title={pr.title ?? number ?? "Pull request"}
        detail={pullRequestDetail(pr)}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onOpen}
          >
            Open
          </Button>
        }
      />
    </CourierCard>
  );
}

function pullRequestDetail(pr: PrLightItem): string {
  const parts = ["Pull request"];
  if (pr.state === "merged") parts.push("merged");
  if (pr.state === "closed") parts.push("closed");
  const checks = checksLine(pr.checksRollup);
  if (checks !== null) parts.push(checks);
  return parts.join(" · ");
}

function checksLine(rollup: PrChecksRollup | null): string | null {
  if (rollup === null || rollup.total === 0) return null;
  if (rollup.failure > 0) return "checks failing";
  if (rollup.pending > 0) return "checks running";
  return "checks passing";
}
