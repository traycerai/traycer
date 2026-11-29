import type { ReactNode } from "react";
import { Check, GitPullRequest, X } from "lucide-react";
import type {
  PrChecksRollup,
  PrLightItem,
} from "@traycer/protocol/host/pr-schemas";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ApprovalSegment } from "@/stores/composer/chat-store";

/** The frame every card under a bot bubble is drawn in. */
export function CourierCard(props: {
  readonly tone: "plain" | "waiting";
  readonly testId: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-testid={props.testId}
      className={cn(
        "flex w-full max-w-lg min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-ui-sm",
        props.tone === "waiting" ? "border-warning/45" : "border-border",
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

/** The command a card is about, on one line. */
export function CourierCardCommand(props: { readonly command: string }) {
  return (
    <div className="mx-3 mb-2.5 truncate rounded-md bg-foreground/6 px-2.5 py-2 font-mono text-code-sm text-foreground/85">
      {props.command}
    </div>
  );
}

/**
 * The fills of a bot's conversation, as alphas of the foreground so they keep
 * their order on every surface: the bot's side a low tint inside a hairline,
 * the person's side clearly stronger and with none.
 */
export const COURIER_BOT_FILL = "border border-border bg-foreground/3";
export const COURIER_PERSON_FILL = "bg-foreground/8";

/**
 * The bot's message bubble, on the left. `actions` float over its top right
 * while it is hovered or holds focus.
 */
export function CourierBotBubble(props: {
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  // Focusable by a click or tap, not by Tab: holding focus is what shows the
  // actions where there is no hover.
  return (
    <div
      tabIndex={props.actions === null ? undefined : -1}
      className={cn(
        "group/courier-bubble relative w-fit min-w-0 max-w-[86%] rounded-2xl px-3.75 py-2.5 outline-none [overflow-wrap:anywhere]",
        COURIER_BOT_FILL,
      )}
    >
      {props.children}
      {props.actions}
    </div>
  );
}

/**
 * A line of the person's inside a bot turn (an answer to a question, a
 * decision on a file edit), on the right like their messages. A direct child
 * of the turn's column, which lines its children up at the start.
 */
export function CourierPersonLine(props: { readonly children: ReactNode }) {
  return (
    <div
      className={cn(
        "w-fit min-w-0 max-w-[86%] self-end rounded-2xl px-3.75 py-2.5 [overflow-wrap:anywhere]",
        COURIER_PERSON_FILL,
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
    <CourierCard tone="plain" testId="courier-settled-approval">
      <CourierCardRow
        icon={
          approved ? (
            <Check className="size-4 text-success-foreground" aria-hidden />
          ) : (
            <X className="size-4 text-destructive" aria-hidden />
          )
        }
        title={settledApprovalTitle(segment, approved, command !== null)}
        detail={approved ? "Allowed once" : "Denied"}
        action={null}
      />
      {command === null ? null : <CourierCardCommand command={command} />}
    </CourierCard>
  );
}

function settledApprovalTitle(
  segment: ApprovalSegment,
  approved: boolean,
  isCommand: boolean,
): string {
  if (isCommand) return approved ? "Ran a command" : "Didn't run a command";
  return segment.description ?? segment.toolName ?? "A tool call";
}

/** A pull request this chat opened, under the turn that opened it. */
export function CourierPullRequestCard(props: {
  readonly pr: PrLightItem;
  readonly onOpen: (pr: PrLightItem) => void;
}) {
  const { pr } = props;
  const number = pr.base === null ? null : `#${pr.base.prNumber}`;
  return (
    <CourierCard tone="plain" testId="courier-pull-request">
      <CourierCardRow
        icon={<GitPullRequest className="size-4" aria-hidden />}
        title={pr.title ?? number ?? "Pull request"}
        detail={pullRequestDetail(pr)}
        action={
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pr.base === null || pr.githubHost === null}
            onClick={() => {
              props.onOpen(pr);
            }}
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
