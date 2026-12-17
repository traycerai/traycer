import { useId, useState, type ReactNode } from "react";
import {
  ArrowRight,
  Bot,
  ChevronRight,
  CircleSlash,
  Flag,
  Layers,
  ListTodo,
  MessageSquare,
  UserRound,
  UsersRound,
} from "lucide-react";
import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { REFERENCE_CHIP } from "@/components/ui/reference-chip-styles";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  a2aReviewNoteIsLong,
  a2aReviewReason,
  type A2aReviewReason,
} from "@/lib/a2a-review/a2a-review-desk";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
  a2aReviewShortId,
  type A2aReviewNaming,
} from "@/lib/a2a-review/a2a-review-names";
import {
  A2A_REVIEW_ROW_MARK_LABEL,
  type A2aReviewRowMark,
} from "@/lib/a2a-review/a2a-review-outcomes";
import {
  a2aReviewPrincipalLabel,
  type A2aReviewBodyState,
} from "@/lib/a2a-review/a2a-review-rows";
import { cn } from "@/lib/utils";

const IDENTITY_ICONS = {
  user: UserRound,
  team: UsersRound,
  bot: Bot,
  agent: Bot,
  environment: Layers,
  task: ListTodo,
  review: MessageSquare,
};

/** Sender → bot. The arrow is drawn only; a screen reader hears "From … to …". */
export function A2aReviewRoute(props: {
  readonly review: A2aReviewSummary;
  readonly naming: A2aReviewNaming;
}): ReactNode {
  const { review, naming } = props;
  return (
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1">
      <span className="sr-only">From </span>
      <A2aReviewNamed
        kind={review.sender.principal.kind}
        text={a2aReviewSenderName(review, naming)}
        id={review.sender.principal.id}
      />
      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
        <ArrowRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="sr-only"> to </span>
        <A2aReviewNamed
          kind="bot"
          text={a2aReviewBotName(review, naming)}
          id={review.target.botId}
        />
      </span>
    </span>
  );
}

export function A2aReviewNamed(props: {
  readonly kind: keyof typeof IDENTITY_ICONS;
  readonly text: string;
  readonly id: string;
}): ReactNode {
  const Icon = IDENTITY_ICONS[props.kind];
  return (
    <TooltipWrapper
      label={props.id}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className={cn(REFERENCE_CHIP, "min-w-0 max-w-full")}>
        <Icon aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{props.text}</span>
      </span>
    </TooltipWrapper>
  );
}

/** Why a message waits: flagged and unchecked reasons carry their icon. */
export function A2aReviewReasonLine(props: {
  readonly reason: A2aReviewReason;
}): ReactNode {
  const { reason } = props;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5",
        reason.kind === "flagged" && "text-warning-foreground",
      )}
    >
      {reason.kind === "flagged" ? (
        <Flag aria-hidden="true" className="size-3.5 shrink-0" />
      ) : null}
      {reason.kind === "unchecked" ? (
        <CircleSlash aria-hidden="true" className="size-3.5 shrink-0" />
      ) : null}
      {reason.label}
    </span>
  );
}

/** "Not confirmed" or "Not sent": the latest decision did not settle it. */
export function A2aReviewMarkBadge(props: {
  readonly mark: A2aReviewRowMark;
}): ReactNode {
  return (
    <Badge
      variant="warning"
      size="xs"
      data-testid={`a2a-review-queue-row-${props.mark}`}
    >
      {A2A_REVIEW_ROW_MARK_LABEL[props.mark]}
    </Badge>
  );
}

/** The message as sent, or where its read stands. */
function A2aReviewMessageText(props: {
  readonly state: A2aReviewBodyState | undefined;
  readonly onRetry: () => void;
}): ReactNode {
  const state: A2aReviewBodyState = props.state ?? { kind: "loading" };
  switch (state.kind) {
    case "loading":
      return (
        <div className="flex items-center py-3">
          <AgentSpinningDots
            className={undefined}
            testId="a2a-review-queue-message-loading"
            variant={undefined}
            tone="muted"
          />
        </div>
      );
    case "error":
      return (
        <div className="flex items-center gap-2 py-2 text-ui-sm text-destructive">
          <span>Couldn't load this message.</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={props.onRetry}
          >
            Try again
          </Button>
        </div>
      );
    case "gone":
      return (
        <p className="py-2 text-ui-sm text-muted-foreground">
          No longer in this queue
        </p>
      );
    case "refused":
      return null;
    case "body":
      return (
        <p
          className="rounded-lg border bg-foreground/5 px-4 py-3.5 text-ui leading-relaxed break-words whitespace-pre-wrap"
          data-testid="a2a-review-queue-message"
        >
          {state.text}
        </p>
      );
  }
}

/** Every id the message carries, in full, behind a disclosure. */
function A2aReviewIdentifiers(props: {
  readonly review: A2aReviewSummary;
}): ReactNode {
  const { review } = props;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rows: ReadonlyArray<readonly [string, string]> = [
    ["Review", review.reviewId],
    [
      a2aReviewPrincipalLabel(review.sender.principal.kind),
      review.sender.principal.id,
    ],
    ["Agent", review.sender.agentId],
    ["Environment", review.sender.environmentId],
    ["Sender task", review.sender.taskId],
    ["Bot", review.target.botId],
    ["Bot task", review.target.taskId],
  ];
  return (
    <div className="mt-4 text-ui-xs text-muted-foreground">
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded-sm py-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        data-testid="a2a-review-queue-identifiers-toggle"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
        Identifiers
      </button>
      <dl
        id={panelId}
        hidden={!open}
        className="mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1"
        data-testid="a2a-review-queue-identifiers"
      >
        {rows.map(([label, id]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd className="font-mono break-all text-foreground select-all">
              {id}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * Screening's note, under its reason. A long one (`a2aReviewNoteIsLong`) is
 * cut to three lines until the reviewer asks for the rest, so the message
 * stays in reach; a short one is shown whole, with nothing to press.
 */
function A2aReviewNote(props: { readonly note: string }): ReactNode {
  const long = a2aReviewNoteIsLong(props.note);
  const [open, setOpen] = useState(false);
  const noteId = useId();
  return (
    <>
      <p
        id={noteId}
        className={cn(
          "break-words whitespace-pre-line",
          long && !open && "line-clamp-3",
        )}
        data-testid="a2a-review-queue-note"
      >
        {props.note}
      </p>
      {long ? (
        <button
          type="button"
          className="self-start rounded-sm text-ui-xs text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          aria-controls={noteId}
          onClick={() => setOpen((value) => !value)}
          data-testid="a2a-review-queue-note-toggle"
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </>
  );
}

/**
 * One message in full: who sent it to which bot, why it waits, the message as
 * sent, and its identifiers. Shared by the reader and the selection panel.
 */
export function A2aReviewMessageDetail(props: {
  readonly review: A2aReviewSummary;
  readonly naming: A2aReviewNaming;
  /** The person's own environments' labels, by id. */
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly mark: A2aReviewRowMark | null;
  readonly body: A2aReviewBodyState | undefined;
  readonly onRetryBody: () => void;
}): ReactNode {
  const { review, naming } = props;
  const reason = a2aReviewReason(review.reviewReason);
  const environment =
    props.environmentLabels.get(review.sender.environmentId) ??
    `Environment ${a2aReviewShortId(naming, review.sender.environmentId)}`;
  return (
    <div className="flex flex-col">
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-ui-sm">
        <dt className="text-muted-foreground">From</dt>
        <dd className="flex min-w-0 flex-wrap gap-1.5">
          <A2aReviewNamed
            kind={review.sender.principal.kind}
            text={a2aReviewSenderName(review, naming)}
            id={review.sender.principal.id}
          />
          <A2aReviewNamed
            kind="agent"
            text={`Agent ${a2aReviewShortId(naming, review.sender.agentId)}`}
            id={review.sender.agentId}
          />
          <A2aReviewNamed
            kind="environment"
            text={environment}
            id={review.sender.environmentId}
          />
        </dd>
        <dt className="text-muted-foreground">To</dt>
        <dd className="flex min-w-0 flex-wrap gap-1.5">
          <A2aReviewNamed
            kind="bot"
            text={a2aReviewBotName(review, naming)}
            id={review.target.botId}
          />
          <A2aReviewNamed
            kind="task"
            text={`Task ${a2aReviewShortId(naming, review.target.taskId)}`}
            id={review.target.taskId}
          />
        </dd>
      </dl>
      {reason === null &&
      review.reviewNote === null &&
      props.mark === null ? null : (
        <div className="mt-5 flex flex-col gap-1 text-ui-sm text-muted-foreground">
          {reason === null ? null : (
            <p className="font-medium text-foreground">
              <A2aReviewReasonLine reason={reason} />
            </p>
          )}
          {review.reviewNote === null ? null : (
            <A2aReviewNote note={review.reviewNote} />
          )}
          {props.mark === null ? null : (
            <div>
              <A2aReviewMarkBadge mark={props.mark} />
            </div>
          )}
        </div>
      )}
      <p className="mt-5 mb-1.5 text-ui-xs text-muted-foreground">
        Message as sent
      </p>
      <A2aReviewMessageText state={props.body} onRetry={props.onRetryBody} />
      <A2aReviewIdentifiers review={review} />
    </div>
  );
}
