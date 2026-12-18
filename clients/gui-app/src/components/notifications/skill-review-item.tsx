import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useIsPresent } from "motion/react";
import {
  skillReviewFeedId,
  skillReviewRowFeedId,
  type SkillReviewEnvironmentRow,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { skillName } from "@/lib/skill-store/skill-store-answers";
import { authorName, requestLine } from "@/lib/skill-store/skill-store-words";
import { NotificationRowControlButton } from "@/components/notifications/notification-row";
import { useHeadingFocusOnRemoval } from "./use-heading-focus-on-removal";

/**
 * A change waiting for this person's decision, among Needs attention's rows:
 * the skill, what the change does, who asked and when, and Review, which
 * opens its review.
 */
export function SkillReviewItem(props: {
  readonly request: SkillReviewRequest;
  readonly onReview: (request: SkillReviewRequest) => void;
  readonly onMarkRead: (request: SkillReviewRequest) => void;
  /** A read of its environment's seen moment is on its way. */
  readonly isMarkingRead: boolean;
  /** The person has read it: it is drawn in Recent activity, without a tick. */
  readonly read: boolean;
}): ReactNode {
  const { request } = props;
  return (
    <ReviewRow
      testId="skill-review-item"
      feedId={skillReviewFeedId(request)}
      title={skillName(request.skill)}
      detail={requestLine(request.skill, request.change)}
      at={request.change.at}
      onReview={() => props.onReview(request)}
      onMarkRead={() => props.onMarkRead(request)}
      isMarkingRead={props.isMarkingRead}
      read={props.read}
    />
  );
}

/**
 * Several skills waiting for this person's decision in one environment, as
 * one of Needs attention's rows: how many, where, who asked last and when,
 * and Review, which opens that environment's Needs approval list.
 */
export function SkillReviewEnvironmentItem(props: {
  readonly row: SkillReviewEnvironmentRow;
  readonly onReview: (row: SkillReviewEnvironmentRow) => void;
  readonly onMarkRead: (row: SkillReviewEnvironmentRow) => void;
  /** A read of its environment's seen moment is on its way. */
  readonly isMarkingRead: boolean;
  /** The person has read it: it is drawn in Recent activity, without a tick. */
  readonly read: boolean;
}): ReactNode {
  const { row } = props;
  return (
    <ReviewRow
      testId="skill-review-environment-item"
      feedId={skillReviewRowFeedId(row)}
      title={`${String(row.skills)} skills waiting for approval`}
      detail={`${row.latest.environmentName} · latest from ${authorName(row.latest.change.by)}`}
      at={row.latest.change.at}
      onReview={() => props.onReview(row)}
      onMarkRead={() => props.onMarkRead(row)}
      isMarkingRead={props.isMarkingRead}
      read={props.read}
    />
  );
}

/**
 * Drawn as a notification's row is: the row is where Up and Down land and
 * Enter there opens Review; inside it the body is the one button that opens
 * Review, named by its Review and described by the rest, and beside it the
 * tick reads the row. Read, by its tick, Review, Mark all read or Clear, it
 * moves from Needs attention to Recent activity with the read look and no
 * tick, until a newer request in its environment makes it unread again; it
 * goes only when nothing waits, for every reviewer once one decides.
 *
 * Needs attention's section still draws its rows while it fades out. A row
 * leaving with it keeps any focus it holds but is marked departing, as a
 * notification row is, so Up and Down step on from it to a live row, and a
 * press no longer opens a change that is already decided. Removed while it
 * holds focus, it hands focus to the center's heading.
 */
function ReviewRow(props: {
  readonly testId: string;
  readonly feedId: string;
  readonly title: string;
  readonly detail: string;
  readonly at: number;
  readonly onReview: () => void;
  readonly onMarkRead: () => void;
  readonly isMarkingRead: boolean;
  readonly read: boolean;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  const labelId = useId();
  const detailId = useId();
  const leaving = !useIsPresent();
  const row = useRef<HTMLDivElement>(null);
  useHeadingFocusOnRemoval(row);
  // Only the row's own keys: Enter on the body or the tick is theirs.
  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (leaving || event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onReview();
  };
  // The tick is disabled while its read is on its way, which would drop
  // keyboard focus out of the row. The row holds it instead, so Up and Down
  // still step on from here, and the row's removal hands it to the heading.
  const onMarkRead = (): void => {
    // A row fading out has already gone from the bell's rows: nothing to read.
    if (leaving) return;
    if (row.current?.contains(document.activeElement) === true)
      row.current.focus({ preventScroll: true });
    props.onMarkRead();
  };
  return (
    // Inset from the feed's divided slot, so the pressable card floats in it.
    <div className="px-2 py-1">
      {/* The feed's arrow-key stop is the row, as on a notification's row,
        and Enter there opens Review; the row itself is not a control. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={row}
        role="group"
        tabIndex={-1}
        onKeyDown={onRowKeyDown}
        data-notification-id={props.feedId}
        data-notification-departing={leaving ? "" : undefined}
        className="relative rounded-lg outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <button
          type="button"
          data-testid={props.testId}
          aria-disabled={leaving}
          aria-labelledby={labelId}
          aria-describedby={detailId}
          onClick={leaving ? undefined : props.onReview}
          className="group flex w-full min-w-0 flex-col items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim"
        >
          <span id={detailId} className="flex w-full min-w-0 items-start gap-2">
            <span
              aria-hidden
              className={cn(
                "mt-1.5 size-1.5 shrink-0 rounded-full bg-info",
                props.read && "invisible",
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                className={cn(
                  "truncate text-ui-sm",
                  props.read
                    ? "font-normal text-foreground/85"
                    : "font-medium text-foreground",
                )}
              >
                {props.title}
              </span>
              <span className="truncate text-ui-xs text-muted-foreground">
                {props.detail}
              </span>
            </span>
            <span className="shrink-0 pt-0.5 text-ui-xs text-muted-foreground tabular-nums">
              {age}
            </span>
          </span>
          {/* Drawn as the board's Review button, under the row's title: the dot
            and its gap in. The row around it is what presses. */}
          <span
            id={labelId}
            className="ms-3.5 inline-flex h-6 items-center rounded-sm bg-primary px-2 text-ui-xs font-medium text-primary-foreground group-hover:bg-primary/90"
          >
            Review
          </span>
        </button>
        {/* Beside the body, not in it, level with Review at the row's end. */}
        {props.read ? null : (
          <div className="absolute end-2.5 bottom-2.5">
            <NotificationRowControlButton
              label="Mark as read"
              testId={`${props.testId}-mark-read`}
              onClick={onMarkRead}
              isPending={props.isMarkingRead}
            />
          </div>
        )}
      </div>
    </div>
  );
}
