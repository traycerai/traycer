import type { ReactNode } from "react";
import { FileText } from "lucide-react";
import type {
  PrChecksRollup,
  PrLightItem,
} from "@traycer/protocol/host/pr-schemas";
import { Button } from "@/components/ui/button";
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
 * A tapped bubble's ring, on a touch screen, where it is what holds the
 * bubble's actions open. Drawn inside the edge, because a list row paints
 * only inside its own box and a bubble can start at its row's top.
 */
export const COURIER_TAP_RING =
  "pointer-coarse:group-focus-within/courier-bubble:ring-2 pointer-coarse:group-focus-within/courier-bubble:ring-inset pointer-coarse:group-focus-within/courier-bubble:ring-info-foreground/80";

/**
 * The bot's message bubble, on the left. A `focusable` one takes focus from a
 * click or tap, not from Tab: holding focus is what shows the actions in the
 * line under it where there is no hover.
 *
 * Its text is set closer than the transcript's prose, and its inline code is
 * a tint inside the sentence (`[data-courier-bubble]` in `index.css`). The
 * chat's column is its measure: a long reply reaches the column's edge rather
 * than stopping at prose's own line cap.
 */
export function CourierBotBubble(props: {
  readonly focusable: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-courier-bubble=""
      tabIndex={props.focusable ? -1 : undefined}
      className={cn(
        "w-fit max-w-full min-w-0 outline-none [--md-block-measure:none] [overflow-wrap:anywhere] [&_.prose]:leading-normal [&_.prose_:is(p,ul,ol)]:my-2",
        COURIER_BOT_BUBBLE,
        // The outline brightens while the bubble's actions show.
        props.focusable &&
          cn(
            "transition-colors pointer-fine:group-hover/courier-bubble:border-foreground/25 pointer-fine:group-focus-within/courier-bubble:border-foreground/25",
            COURIER_TAP_RING,
          ),
      )}
    >
      {props.children}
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
