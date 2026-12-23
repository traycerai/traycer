import { useId, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type {
  A2aReviewDecideRequest,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  A2aReviewMarkBadge,
  A2aReviewMessageDetail,
  A2aReviewNamed,
  A2aReviewReasonLine,
  A2aReviewRoute,
} from "@/components/a2a-review/a2a-review-desk-parts";
import type { A2aReviewDeskController } from "@/components/a2a-review/use-a2a-review-desk";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogClose } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  a2aReviewCommentLabel,
  a2aReviewSelectedSenderCount,
  isA2aReviewCommentOverLimit,
} from "@/lib/a2a-review/a2a-review-comment";
import {
  a2aReviewNotableReason,
  a2aReviewSelectionHint,
  type A2aReviewSessionEntry,
} from "@/lib/a2a-review/a2a-review-desk";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
  a2aReviewShortId,
  type A2aReviewNaming,
} from "@/lib/a2a-review/a2a-review-names";
import type { A2aReviewOutcomeTone } from "@/lib/a2a-review/a2a-review-outcomes";
import type { A2aReviewBodyState } from "@/lib/a2a-review/a2a-review-rows";
import { cn } from "@/lib/utils";

type Decision = A2aReviewDecideRequest["decision"];

/** The element the desk moves focus to when the reader's content changes. */
export const A2A_REVIEW_READER_FOCUS = "[data-a2a-review-reader-focus]";

const TONE_CLASS: Readonly<Record<A2aReviewOutcomeTone, string>> = {
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  muted: "text-foreground",
};

/** What the reader needs from the queue around it. */
export interface A2aReviewReaderContext {
  readonly desk: A2aReviewDeskController;
  readonly naming: A2aReviewNaming;
  readonly environmentLabels: ReadonlyMap<string, string>;
  /** Each on-screen message's read, by review id. */
  readonly bodies: ReadonlyMap<string, A2aReviewBodyState>;
  readonly onRetryBody: (reviewId: string) => void;
  readonly narrow: boolean;
  readonly inline: boolean;
  readonly waitingCount: number;
  /** The host serves `a2aReview.decide`. */
  readonly canDecide: boolean;
  /** The decision being sent, or `null`. */
  readonly pendingDecision: Decision | null;
  readonly onOpen: (
    reviewId: string,
    index: number,
    focusReader: boolean,
  ) => void;
}

function PendingDots(props: { readonly shown: boolean }): ReactNode {
  return props.shown ? (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  ) : null;
}

function readerPosition(desk: A2aReviewDeskController): string {
  if (desk.state.tab === "decided") return "Decided this session";
  // Holding for the list: nothing is announced, empty least of all.
  if (desk.holding) return "";
  if (desk.shown.length === 0) return "Queue clear";
  if (desk.mode === "inspect") return "";
  if (desk.mode === "selection") return `${desk.state.picked.length} selected`;
  const index = desk.shown.findIndex((row) => row.reviewId === desk.currentId);
  return index === -1 ? "" : `${index + 1} of ${desk.shown.length}`;
}

function ReaderBar(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk, narrow } = props.context;
  const waiting = desk.state.tab === "waiting";
  const index = desk.shown.findIndex((row) => row.reviewId === desk.currentId);
  const reading = desk.mode !== "selection" && waiting && index !== -1;
  const showNav = reading && !(narrow && desk.mode === "inspect");
  const go = (to: number): void => {
    const row = desk.shown.at(to);
    if (row === undefined) return;
    // At either end the pressed button goes inert; focus moves to the message.
    const end = to === 0 || to === desk.shown.length - 1;
    props.context.onOpen(row.reviewId, to, end);
  };
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
      {narrow ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => desk.dispatch({ type: "list" })}
          data-testid="a2a-review-queue-back"
        >
          <ChevronLeft aria-hidden="true" />
          Waiting {props.context.waitingCount}
        </Button>
      ) : null}
      <span
        className="ml-auto px-2 text-ui-xs text-muted-foreground tabular-nums"
        data-testid="a2a-review-queue-position"
      >
        {readerPosition(desk)}
      </span>
      {showNav ? (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Previous message"
            disabled={index <= 0}
            onClick={() => go(index - 1)}
            data-testid="a2a-review-queue-prev"
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Next message"
            disabled={index >= desk.shown.length - 1}
            onClick={() => go(index + 1)}
            data-testid="a2a-review-queue-next"
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </>
      ) : null}
      {waiting && desk.mode === "inspect" ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => desk.dispatch({ type: "review" })}
          data-testid="a2a-review-queue-back-to-selection"
        >
          Back to {desk.state.picked.length} selected
        </Button>
      ) : null}
      {waiting && desk.mode === "selection" ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.context.pendingDecision !== null}
          onClick={() => desk.dispatch({ type: "clear" })}
          data-testid="a2a-review-queue-clear-selection"
        >
          Clear selection
        </Button>
      ) : null}
    </div>
  );
}

/** What the session decided, newest first; one line per message. */
function DecidedEntries(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk, naming } = props.context;
  if (desk.state.log.length === 0) {
    return (
      <p className="mt-4 text-ui-sm text-muted-foreground">No decisions yet.</p>
    );
  }
  return (
    <ul
      className="m-0 mt-2 flex list-none flex-col p-0"
      data-testid="a2a-review-queue-decided"
    >
      {desk.state.log.map((entry) => (
        <DecidedEntry
          key={entry.reviewId}
          entry={entry}
          context={props.context}
        >
          {entry.review === undefined ? null : (
            <span className="text-ui-sm">
              <A2aReviewRoute review={entry.review} naming={naming} />
            </span>
          )}
        </DecidedEntry>
      ))}
    </ul>
  );
}

function DecidedEntry(props: {
  readonly entry: A2aReviewSessionEntry;
  readonly context: A2aReviewReaderContext;
  readonly children: ReactNode;
}): ReactNode {
  const { entry, context } = props;
  // A message this session could not settle that still waits can be tried
  // again; one whose row left keeps only its line here.
  const retryAt = entry.settled
    ? -1
    : context.desk.shown.findIndex((row) => row.reviewId === entry.reviewId);
  return (
    <li
      className="grid gap-1 border-b py-3.5"
      data-testid="a2a-review-queue-decided-entry"
      data-review-id={entry.reviewId}
      data-mark={entry.mark ?? undefined}
    >
      {props.children}
      <span
        className={cn("text-ui-sm font-medium", TONE_CLASS[entry.outcome.tone])}
      >
        {entry.outcome.title}
      </span>
      {entry.outcome.detail === null ? null : (
        <span className="text-ui-xs text-muted-foreground">
          {entry.outcome.detail}
        </span>
      )}
      <span className="flex items-center gap-3 text-ui-xs text-muted-foreground">
        <A2aReviewNamed
          kind="review"
          text={`Review ${a2aReviewShortId(context.naming, entry.reviewId)}`}
          id={entry.reviewId}
        />
        {retryAt === -1 ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => context.onOpen(entry.reviewId, retryAt, true)}
            data-testid="a2a-review-queue-decided-retry"
          >
            Try again
          </Button>
        )}
      </span>
    </li>
  );
}

function SelectionItem(props: {
  readonly review: A2aReviewSummary;
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { review, context } = props;
  const { desk, naming } = context;
  const panelId = useId();
  const expanded = desk.state.expanded.includes(review.reviewId);
  const reason = a2aReviewNotableReason(review.reviewReason);
  const mark = desk.marks.get(review.reviewId) ?? null;
  const name = `${a2aReviewSenderName(review, naming)} to ${a2aReviewBotName(review, naming)}`;
  return (
    <li
      className="border-b py-2"
      data-testid="a2a-review-queue-selection-item"
      data-review-id={review.reviewId}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-1.5 rounded-sm py-1.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() =>
            desk.dispatch({ type: "expand", reviewId: review.reviewId })
          }
          data-testid="a2a-review-queue-selection-expand"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "mt-0.5 size-4 shrink-0 transition-transform",
              expanded && "rotate-90",
            )}
          />
          <span className="flex min-w-0 flex-col gap-1">
            <A2aReviewRoute review={review} naming={naming} />
            {reason === null && mark === null ? null : (
              <span className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
                {mark === null ? null : <A2aReviewMarkBadge mark={mark} />}
                {reason === null ? null : (
                  <A2aReviewReasonLine reason={reason} />
                )}
              </span>
            )}
          </span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={context.pendingDecision !== null}
          aria-label={`Remove ${name}`}
          onClick={() =>
            desk.dispatch({ type: "pick", reviewId: review.reviewId })
          }
          data-testid="a2a-review-queue-selection-remove"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div id={panelId} hidden={!expanded} className="pt-3 pb-2 pl-6">
        {expanded ? (
          <A2aReviewMessageDetail
            review={review}
            naming={naming}
            environmentLabels={context.environmentLabels}
            mark={mark}
            body={context.bodies.get(review.reviewId)}
            onRetryBody={() => context.onRetryBody(review.reviewId)}
          />
        ) : null}
      </div>
    </li>
  );
}

function SelectionPanel(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk } = props.context;
  return (
    <div data-testid="a2a-review-queue-selection">
      <h2
        tabIndex={-1}
        className="text-ui font-semibold outline-none"
        data-a2a-review-reader-focus=""
      >
        Review selection
      </h2>
      <ul className="m-0 mt-2 flex list-none flex-col p-0">
        {desk.selection.map((row) => (
          <SelectionItem
            key={row.reviewId}
            review={row}
            context={props.context}
          />
        ))}
      </ul>
      <p
        className="mt-4 text-ui-sm text-muted-foreground"
        data-testid="a2a-review-queue-selection-hint"
      >
        {a2aReviewSelectionHint(desk.selection, desk.state.opened)}
      </p>
    </div>
  );
}

function MessageView(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk, naming } = props.context;
  const review = desk.current;
  if (review === undefined) {
    return (
      <div className="flex justify-center py-6">
        <AgentSpinningDots
          className={undefined}
          testId="a2a-review-queue-reader-loading"
          variant={undefined}
          tone="muted"
        />
      </div>
    );
  }
  return (
    <article
      key={review.reviewId}
      tabIndex={-1}
      aria-label={`Message from ${a2aReviewSenderName(review, naming)} to ${a2aReviewBotName(review, naming)}`}
      className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="a2a-review-queue-reader"
      data-review-id={review.reviewId}
      data-a2a-review-reader-focus=""
    >
      <A2aReviewMessageDetail
        review={review}
        naming={naming}
        environmentLabels={props.context.environmentLabels}
        mark={desk.marks.get(review.reviewId) ?? null}
        body={props.context.bodies.get(review.reviewId)}
        onRetryBody={() => props.context.onRetryBody(review.reviewId)}
      />
    </article>
  );
}

function ReaderPane(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk } = props.context;
  // Holding for the list shows the reader waiting, never an empty queue: the
  // message that takes over may still be on its way.
  if (desk.state.tab === "waiting" && desk.holding) {
    return <MessageView context={props.context} />;
  }
  if (desk.state.tab === "decided" || desk.shown.length === 0) {
    const decided = desk.state.tab === "decided";
    return (
      <div data-testid={decided ? undefined : "a2a-review-queue-empty"}>
        <h2
          tabIndex={-1}
          className="text-ui font-semibold outline-none"
          data-a2a-review-reader-focus=""
        >
          {decided ? "Decided this session" : "Nothing waiting"}
        </h2>
        <DecidedEntries context={props.context} />
        {decided || props.context.inline ? null : (
          <div className="mt-4">
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                data-testid="a2a-review-queue-close"
              >
                Close
              </Button>
            </DialogClose>
          </div>
        )}
      </div>
    );
  }
  if (desk.mode === "selection")
    return <SelectionPanel context={props.context} />;
  return <MessageView context={props.context} />;
}

/**
 * Why the decision waits on the reviewer, if it does: a selection the list
 * does not show whole, or a target the list put in front of them on its own.
 */
function DecisionHold(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk } = props.context;
  const missing = desk.mode === "selection" ? desk.selectionMissing : 0;
  if (missing > 0) {
    return (
      <p
        role="status"
        className="shrink-0 text-ui-xs text-warning-foreground"
        data-testid="a2a-review-queue-selection-incomplete"
      >
        Selection incomplete:{" "}
        {missing === 1
          ? "1 selected message isn't"
          : `${missing} selected messages aren't`}{" "}
        shown right now.
      </p>
    );
  }
  if (desk.state.armed) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 text-ui-xs text-warning-foreground"
      data-testid="a2a-review-queue-retargeted"
    >
      <span>
        {desk.mode === "selection"
          ? "The selection changed."
          : "The message you were reading left the queue."}
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => desk.dispatch({ type: "arm" })}
        data-testid="a2a-review-queue-arm"
      >
        Continue
      </Button>
    </div>
  );
}

/**
 * Whether the decision buttons are off. One message is decided only once it
 * has been read in full; a selection is decided as picked, its unopened
 * messages counted in the panel, but only while the list shows it whole.
 */
function decisionBlocked(
  context: A2aReviewReaderContext,
  targets: readonly A2aReviewSummary[],
  tooLong: boolean,
): boolean {
  const { desk } = context;
  const selection = desk.mode === "selection";
  const readInFull =
    selection ||
    (desk.currentId !== null &&
      context.bodies.get(desk.currentId)?.kind === "body");
  return (
    !context.canDecide ||
    context.pendingDecision !== null ||
    desk.state.cooldown ||
    !desk.state.armed ||
    tooLong ||
    targets.length === 0 ||
    !readInFull ||
    (selection && desk.selectionMissing > 0)
  );
}

/**
 * The comment and the decision, pinned under the message or the selection.
 * Drawn for exactly one target (`scope`): the reader keys it by that target,
 * so a control drawn for one message never acts on another.
 */
function DecisionBar(props: {
  readonly context: A2aReviewReaderContext;
  readonly scope: string;
}): ReactNode {
  const { desk, pendingDecision } = props.context;
  const { scope } = props;
  const commentId = useId();
  const errorId = useId();
  const selection = desk.mode === "selection";
  const targets = selection
    ? desk.selection
    : desk.shown.filter((row) => row.reviewId === desk.currentId);
  const label = a2aReviewCommentLabel(
    a2aReviewSelectedSenderCount(
      targets.map((row) => row.reviewId),
      targets,
    ),
  );
  const tooLong = isA2aReviewCommentOverLimit(desk.comment);
  const disabled = decisionBlocked(props.context, targets, tooLong);
  // An incomplete selection keeps its draft as it is: nothing edits it.
  const incomplete = selection && desk.selectionMissing > 0;
  const count = selection ? ` ${targets.length}` : "";
  return (
    // Pinned under the reader and never more than part of it: 60% of the
    // reader, 45% on a window under 40rem tall (a phone on its side, a short
    // desktop window), where the message would otherwise be left a sliver.
    // The comment field is what gives way: the hold note, the error and the
    // buttons keep their room, and only past all of them does the bar scroll.
    <div
      data-native-scrollbar="true"
      className="flex max-h-[60%] shrink-0 flex-col gap-2.5 overflow-y-auto border-t px-5 py-4 [@media(max-height:40rem)]:max-h-[45%] [@media(max-height:40rem)]:py-3"
    >
      <DecisionHold context={props.context} />
      <Textarea
        id={commentId}
        size="sm"
        rows={1}
        className="min-h-10 max-h-32 w-full [@media(max-height:40rem)]:max-h-16"
        aria-label={label}
        placeholder={label}
        value={desk.comment}
        disabled={pendingDecision !== null || incomplete}
        aria-invalid={tooLong}
        aria-describedby={tooLong ? errorId : undefined}
        onChange={(event) =>
          desk.dispatch({ type: "draft", key: scope, text: event.target.value })
        }
        data-testid="a2a-review-queue-comment"
      />
      {tooLong ? (
        <p id={errorId} className="shrink-0 text-ui-xs text-destructive">
          This comment is too long.
        </p>
      ) : null}
      <div className="flex shrink-0 flex-wrap items-center gap-2.5">
        {selection ? (
          <span className="text-ui-xs text-muted-foreground max-md:w-full">
            Applies to all selected messages
          </span>
        ) : null}
        <span className="flex flex-1 items-center justify-end gap-2.5">
          <Button
            type="button"
            variant="outline"
            className="max-md:flex-1"
            disabled={disabled}
            onClick={() => void desk.decide("reject", scope)}
            data-testid="a2a-review-queue-reject"
          >
            <PendingDots shown={pendingDecision === "reject"} />
            Reject{count}
          </Button>
          <Button
            type="button"
            className="max-md:flex-1"
            disabled={disabled}
            onClick={() => void desk.decide("approve", scope)}
            data-testid="a2a-review-queue-approve"
          >
            <PendingDots shown={pendingDecision === "approve"} />
            Approve{count}
          </Button>
        </span>
      </div>
    </div>
  );
}

/**
 * Which pane the reader scrolls: the session's decisions, the empty queue,
 * the selection, or one message, read or inspected.
 */
function readerPaneKey(desk: A2aReviewDeskController): string {
  if (desk.state.tab === "decided") return "decided";
  if (desk.shown.length === 0) return "empty";
  if (desk.mode === "selection") return "selection";
  return `${desk.mode}:${desk.currentId ?? ""}`;
}

/**
 * The reader: one message read in full, or the selection to decide together,
 * or what this session decided. A message read while a selection stands is
 * read-only; the decision bar returns with "Back to N selected".
 */
export function A2aReviewDeskReader(props: {
  readonly context: A2aReviewReaderContext;
}): ReactNode {
  const { desk } = props.context;
  const receipt = desk.state.receipt;
  const deciding =
    desk.state.tab === "waiting" &&
    desk.shown.length > 0 &&
    desk.mode !== "inspect";
  return (
    <section aria-label="Reader" className="flex min-h-0 min-w-0 flex-col">
      <ReaderBar context={props.context} />
      <div
        role="status"
        className={cn(
          "shrink-0 text-ui-sm",
          receipt !== null && "px-5 py-2.5",
          receipt?.tone === "success" &&
            "bg-success/10 text-success-foreground",
          receipt?.tone === "warning" &&
            "bg-warning/10 text-warning-foreground",
        )}
        data-testid="a2a-review-queue-receipt"
      >
        {receipt?.text}
      </div>
      {/* Keyed by the pane it shows: another message or pane starts at the
          top, while an edit in place (a comment, a selection item opened or
          closed) keeps the reader where it was. */}
      <div
        key={readerPaneKey(desk)}
        data-native-scrollbar="true"
        className="min-h-0 flex-1 overflow-y-auto px-6 py-5 max-md:px-4"
        data-testid="a2a-review-queue-reader-scroll"
      >
        <ReaderPane context={props.context} />
      </div>
      {deciding && desk.draftKey !== null ? (
        <DecisionBar
          key={desk.draftKey}
          context={props.context}
          scope={desk.draftKey}
        />
      ) : null}
    </section>
  );
}
