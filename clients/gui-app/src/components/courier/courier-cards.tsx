import type { ReactNode } from "react";
import { Check, FileText, X } from "lucide-react";
import type {
  PrChecksRollup,
  PrLightItem,
} from "@traycer/protocol/host/pr-schemas";
import { Button } from "@/components/ui/button";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import type { ApprovalSegment } from "@/stores/composer/chat-store";

/**
 * The frame every card under a bot bubble is drawn in, on the bot's hairline.
 * An answered question keeps the round corners of the bubble that asked it.
 */
export function CourierCard(props: {
  readonly tone: "plain" | "waiting";
  readonly shape: "card" | "answered";
  readonly testId: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-testid={props.testId}
      className={cn(
        "flex w-full max-w-xl min-w-0 flex-col overflow-hidden border bg-card text-ui-sm",
        props.shape === "answered" ? "rounded-4xl" : "rounded-lg",
        props.tone === "waiting" ? "border-warning/45" : "border-input",
      )}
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
 * The command a card is about. A `whole` one, which the person is deciding
 * on, keeps every line and wraps, scrolling past a few lines; otherwise one
 * line.
 */
export function CourierCardCommand(props: {
  readonly command: string;
  readonly whole: boolean;
}) {
  return (
    <div
      className={cn(
        "mx-3 mb-2.5 rounded-md bg-foreground/6 px-2.5 py-2 font-mono text-code-sm text-foreground",
        props.whole
          ? "max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
          : "truncate",
      )}
    >
      {props.command}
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
 * a tint inside the sentence (`[data-courier-bubble]` in `index.css`).
 */
export function CourierBotBubble(props: {
  readonly focusable: boolean;
  readonly children: ReactNode;
}) {
  const phone = useIsMobileViewport();
  return (
    <div
      data-courier-bubble=""
      tabIndex={props.focusable ? -1 : undefined}
      className={cn(
        "w-fit min-w-0 rounded-4xl px-4 py-3 outline-none [overflow-wrap:anywhere] [&_.prose]:leading-normal [&_.prose_:is(p,ul,ol)]:my-2",
        phone ? "max-w-[92%]" : "max-w-[86%]",
        COURIER_BOT_OUTLINE,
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

/** A decided approval, under the bubble of the turn that asked for it. */
export function CourierSettledApprovalCard(props: {
  readonly segment: ApprovalSegment;
}) {
  const { segment } = props;
  if (segment.decision === null) return null;
  const approved = segment.decision.approved;
  const command =
    segment.inputDetail?.kind === "command"
      ? segment.inputDetail.command
      : null;
  return (
    <CourierCard tone="plain" shape="card" testId="courier-settled-approval">
      <CourierCardRow
        icon={
          approved ? (
            <Check className="size-4 text-success-foreground" aria-hidden />
          ) : (
            <X className="size-4 text-destructive" aria-hidden />
          )
        }
        title={settledApprovalTitle(segment, command !== null, approved)}
        detail={approved ? "Allowed once" : "Denied"}
        action={null}
      />
      {command === null ? null : (
        <CourierCardCommand command={command} whole={false} />
      )}
    </CourierCard>
  );
}

function settledApprovalTitle(
  segment: ApprovalSegment,
  isCommand: boolean,
  approved: boolean,
): string {
  if (isCommand) return approved ? "Ran a command" : "Didn't run a command";
  return segment.description ?? segment.toolName ?? "A tool call";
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
    <CourierCard tone="plain" shape="card" testId="courier-pull-request">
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
