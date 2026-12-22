import { useId, type KeyboardEvent, type ReactNode } from "react";
import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import {
  A2aReviewMarkBadge,
  A2aReviewReasonLine,
  A2aReviewRoute,
} from "@/components/a2a-review/a2a-review-desk-parts";
import type { A2aReviewDeskController } from "@/components/a2a-review/use-a2a-review-desk";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SelectAllToggle } from "@/components/ui/select-all-toggle";
import { a2aReviewNotableReason } from "@/lib/a2a-review/a2a-review-desk";
import { a2aReviewRowOpenAt } from "@/lib/a2a-review/a2a-review-desk-focus";
import type { A2aReviewDeskTab } from "@/lib/a2a-review/a2a-review-desk-state";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
  type A2aReviewNaming,
} from "@/lib/a2a-review/a2a-review-names";
import type { A2aReviewRowMark } from "@/lib/a2a-review/a2a-review-outcomes";
import type { A2aReviewQueueView } from "@/lib/a2a-review/a2a-review-queue-view";
import { toggleAllShownA2aReviews } from "@/lib/a2a-review/a2a-review-selection";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

function PendingDots(props: { readonly shown: boolean }): ReactNode {
  return props.shown ? (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  ) : null;
}

function DeskTab(props: {
  readonly tab: A2aReviewDeskTab;
  readonly active: boolean;
  readonly count: number;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onSelect}
      className="inline-flex h-12 items-center gap-1.5 rounded-none text-ui-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:text-foreground aria-pressed:shadow-[inset_0_-2px_0_currentColor]"
      data-testid={`a2a-review-queue-tab-${props.tab}`}
    >
      {props.children}
      <span className="rounded-md bg-foreground/8 px-1.5 text-ui-xs tabular-nums">
        {props.count}
      </span>
    </button>
  );
}

/** One waiting message: its own checkbox, and a button that reads it. */
function A2aReviewDeskRow(props: {
  readonly review: A2aReviewSummary;
  readonly index: number;
  readonly naming: A2aReviewNaming;
  /** The reader shows it now. */
  readonly current: boolean;
  /** It is marked as the desk's focus: the current message, or a picked one. */
  readonly highlighted: boolean;
  readonly picked: boolean;
  readonly opened: boolean;
  readonly mark: A2aReviewRowMark | null;
  readonly selectionDisabled: boolean;
  readonly onOpen: (reviewId: string, index: number) => void;
  readonly onPick: (reviewId: string) => void;
  /** Up and down on its reading button, from its place in the list. */
  readonly onMoveKey: (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => void;
}): ReactNode {
  const { review } = props;
  const checkboxId = useId();
  const age = useRelativeTimestamp(review.createdAt);
  const reason = a2aReviewNotableReason(review.reviewReason);
  const route = `${a2aReviewSenderName(review, props.naming)} to ${a2aReviewBotName(review, props.naming)}`;
  return (
    <li
      className={cn(
        "flex items-stretch border-t first:border-t-0",
        props.highlighted &&
          "bg-foreground/8 shadow-[inset_3px_0_0_currentColor]",
      )}
      data-testid="a2a-review-queue-row"
      data-review-id={review.reviewId}
    >
      {/* The whole touch target toggles the checkbox, once: a press on the
          checkbox itself is its own, and the label passes on the rest. The
          row's reading button beside it is separate. */}
      <label
        htmlFor={checkboxId}
        className="grid min-h-11 min-w-11 cursor-pointer place-items-center"
      >
        <Checkbox
          id={checkboxId}
          checked={props.picked}
          disabled={props.selectionDisabled}
          onCheckedChange={() => props.onPick(review.reviewId)}
          aria-label={`Select ${route}`}
        />
      </label>
      <button
        type="button"
        className="flex min-w-0 flex-1 flex-col gap-1 py-3 pr-3.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-current={props.current ? "true" : undefined}
        onClick={() => props.onOpen(review.reviewId, props.index)}
        onKeyDown={(event) => props.onMoveKey(event, props.index)}
        data-testid="a2a-review-queue-row-open"
        data-a2a-review-row-open={props.index}
      >
        <span className="flex w-full items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1",
              props.opened ? "font-normal" : "font-semibold",
            )}
          >
            <A2aReviewRoute review={review} naming={props.naming} />
          </span>
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            {age}
          </span>
        </span>
        {reason === null && props.mark === null ? null : (
          <span className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
            {props.mark === null ? null : (
              <A2aReviewMarkBadge mark={props.mark} />
            )}
            {reason === null ? null : <A2aReviewReasonLine reason={reason} />}
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * Up and down on a row's reading button move to the next or previous row's
 * button, reading each as it is reached.
 */
function moveBetweenRows(
  event: KeyboardEvent<HTMLButtonElement>,
  from: number,
  rows: readonly A2aReviewSummary[],
  onOpen: (reviewId: string, index: number) => void,
): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const to = from + (event.key === "ArrowDown" ? 1 : -1);
  if (to < 0 || to >= rows.length) return;
  event.preventDefault();
  event.currentTarget
    .closest("ul")
    ?.querySelector<HTMLElement>(a2aReviewRowOpenAt(to))
    ?.focus();
  onOpen(rows[to].reviewId, to);
}

function WaitingRows(props: {
  readonly desk: A2aReviewDeskController;
  readonly naming: A2aReviewNaming;
  readonly narrow: boolean;
  readonly selectionDisabled: boolean;
  readonly onOpen: (reviewId: string, index: number) => void;
}): ReactNode {
  const { desk } = props;
  const pickedIds = new Set(desk.state.picked);
  const showingReader = !props.narrow || !desk.state.listing;
  if (desk.shown.length === 0 && desk.holding) {
    return (
      <div className="flex justify-center px-4 py-6">
        <AgentSpinningDots
          className={undefined}
          testId="a2a-review-queue-list-holding"
          variant={undefined}
          tone="muted"
        />
      </div>
    );
  }
  if (desk.shown.length === 0) {
    return (
      <p
        className="px-4 py-6 text-ui-sm text-muted-foreground"
        data-testid="a2a-review-queue-list-empty"
      >
        Nothing waiting
      </p>
    );
  }
  return (
    <ul
      className="m-0 flex list-none flex-col p-0"
      data-testid="a2a-review-queue-list"
    >
      {desk.shown.map((row, index) => {
        const current = desk.currentId === row.reviewId && showingReader;
        return (
          <A2aReviewDeskRow
            key={row.reviewId}
            review={row}
            index={index}
            naming={props.naming}
            current={current}
            highlighted={
              desk.mode === "selection" ? pickedIds.has(row.reviewId) : current
            }
            picked={pickedIds.has(row.reviewId)}
            opened={desk.state.opened.has(row.reviewId)}
            mark={desk.marks.get(row.reviewId) ?? null}
            selectionDisabled={props.selectionDisabled}
            onOpen={props.onOpen}
            onPick={(reviewId) => desk.dispatch({ type: "pick", reviewId })}
            onMoveKey={(event, from) =>
              moveBetweenRows(event, from, desk.shown, props.onOpen)
            }
          />
        );
      })}
    </ul>
  );
}

function SelectAllRow(props: {
  readonly desk: A2aReviewDeskController;
  readonly disabled: boolean;
}): ReactNode {
  const { desk } = props;
  const selectedShown = desk.selection.length;
  const allShown = desk.shown.length > 0 && selectedShown === desk.shown.length;
  return (
    <div className="flex min-h-11 items-center border-b px-3">
      <SelectAllToggle
        accessibleLabel="Select every message shown"
        selectableCount={desk.shown.length}
        selectedCount={selectedShown}
        disabled={props.disabled}
        testId="a2a-review-queue-select-all"
        onToggle={() =>
          desk.dispatch({
            type: "select",
            picked: toggleAllShownA2aReviews(desk.state.picked, desk.shown),
          })
        }
        actionLabel={
          allShown ? "Deselect all" : `Select ${desk.shown.length} shown`
        }
      />
    </div>
  );
}

/**
 * The waiting list, oldest first, and what this session decided. Clicking a
 * row reads it, whatever is selected; only the checkboxes and the selection
 * controls change the selection.
 */
export function A2aReviewDeskList(props: {
  readonly desk: A2aReviewDeskController;
  readonly ready: Extract<A2aReviewQueueView, { kind: "ready" }>;
  readonly naming: A2aReviewNaming;
  readonly waitingCount: number;
  readonly narrow: boolean;
  /** A decision is being sent: the selection holds still. */
  readonly selectionDisabled: boolean;
  /** "Team settings → Message review", where this viewer may open the queue. */
  readonly settingsHint: boolean;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onLoadMore: () => void;
  readonly onOpen: (reviewId: string, index: number) => void;
}): ReactNode {
  const { desk, ready } = props;
  const arrivals = desk.arrivals.length;
  const picked = desk.state.picked.length;
  const waiting = desk.state.tab === "waiting";
  return (
    <aside
      aria-label="Messages"
      className="flex min-h-0 min-w-0 flex-col border-r bg-foreground/3 max-md:border-r-0"
    >
      <div className="flex h-12 shrink-0 items-center gap-5 border-b px-4">
        <DeskTab
          tab="waiting"
          active={waiting}
          count={props.waitingCount}
          onSelect={() =>
            desk.dispatch(
              props.narrow ? { type: "list" } : { type: "tab", tab: "waiting" },
            )
          }
        >
          Waiting
        </DeskTab>
        <DeskTab
          tab="decided"
          active={!waiting}
          count={desk.decidedCount}
          onSelect={() => desk.dispatch({ type: "tab", tab: "decided" })}
        >
          Decided
        </DeskTab>
      </div>
      {ready.refreshFailed ? (
        <div
          role="status"
          className="flex items-center gap-2 border-b px-4 py-2 text-ui-xs text-destructive"
        >
          <span>Couldn't refresh the queue.</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={props.refreshing}
            aria-busy={props.refreshing}
            onClick={props.onRefresh}
          >
            <PendingDots shown={props.refreshing} />
            Try again
          </Button>
        </div>
      ) : null}
      <div
        data-native-scrollbar="true"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        {waiting ? (
          <>
            {arrivals === 0 ? null : (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="w-full"
                onClick={() =>
                  desk.dispatch({
                    type: "see",
                    ids: desk.arrivals.map((row) => row.reviewId),
                  })
                }
                data-testid="a2a-review-queue-arrivals"
              >
                {arrivals === 1 ? "1 new message" : `${arrivals} new messages`}{" "}
                · Show
              </Button>
            )}
            {desk.shown.length === 0 ? null : (
              <SelectAllRow desk={desk} disabled={props.selectionDisabled} />
            )}
            <WaitingRows
              desk={desk}
              naming={props.naming}
              narrow={props.narrow}
              selectionDisabled={props.selectionDisabled}
              onOpen={props.onOpen}
            />
            {ready.hasMore || ready.loadingMore ? (
              <div className="flex justify-center px-4 py-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={ready.loadingMore}
                  onClick={props.onLoadMore}
                  data-testid="a2a-review-queue-load-more"
                >
                  <PendingDots shown={ready.loadingMore} />
                  Load more
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <p className="px-4 py-3 text-ui-xs text-muted-foreground">
            Decisions from this review session
          </p>
        )}
      </div>
      {props.settingsHint && !props.narrow ? (
        <p
          className="shrink-0 border-t px-4 py-3.5 text-ui-xs text-muted-foreground"
          data-testid="a2a-review-queue-settings-hint"
        >
          Team settings → Message review
        </p>
      ) : null}
      {props.narrow && waiting && picked > 0 ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t p-3">
          <Button
            type="button"
            variant="ghost"
            disabled={props.selectionDisabled}
            onClick={() => desk.dispatch({ type: "clear" })}
            data-testid="a2a-review-queue-clear-selection"
          >
            Clear
          </Button>
          <Button
            type="button"
            onClick={() => desk.dispatch({ type: "review" })}
            data-testid="a2a-review-queue-review-selected"
          >
            Review {picked} selected
          </Button>
        </div>
      ) : null}
    </aside>
  );
}
