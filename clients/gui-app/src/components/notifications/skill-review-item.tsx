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
 * A change waiting for this person's decision, as one of the bell's rows: the
 * skill, what the change does, who asked and when. Pressing it opens its
 * review.
 */
export function SkillReviewItem(props: {
  readonly request: SkillReviewRequest;
  readonly onReview: (request: SkillReviewRequest) => void;
  readonly onMarkRead: (request: SkillReviewRequest) => void;
  /** A read of its environment's seen moment is on its way. */
  readonly isMarkingRead: boolean;
  /** The person has read it: it is drawn in Recent activity, without a mark-read control. */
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
 * one of the bell's rows: how many, where, who asked last and when. Pressing
 * it opens that environment's Needs approval list.
 */
export function SkillReviewEnvironmentItem(props: {
  readonly row: SkillReviewEnvironmentRow;
  readonly onReview: (row: SkillReviewEnvironmentRow) => void;
  readonly onMarkRead: (row: SkillReviewEnvironmentRow) => void;
  /** A read of its environment's seen moment is on its way. */
  readonly isMarkingRead: boolean;
  /** The person has read it: it is drawn in Recent activity, without a mark-read control. */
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
 * Drawn as a notification's row is: the row is where Up and Down land, and
 * Enter there opens it; inside it the body is the button that opens it, named
 * by its title and described by its detail, and beside it the age and the
 * mark-read control. Read by that control, by opening it, by Mark all read or
 * by Clear, it is listed in Recent activity with the read look and no mark-read control,
 * until a newer request in its environment makes it unread again; it goes
 * only when nothing waits, for every reviewer once one decides.
 *
 * A section still draws its rows while it fades out. A row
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
  const titleId = useId();
  const reviewId = useId();
  const detailId = useId();
  const leaving = !useIsPresent();
  const row = useRef<HTMLDivElement>(null);
  useHeadingFocusOnRemoval(row);
  // Only the row's own keys: Enter on the body or the mark-read control is theirs.
  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (leaving || event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onReview();
  };
  // The mark-read control is disabled while its read is on its way, which would drop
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
        and Enter there opens it; the row itself is not a control. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={row}
        role="group"
        tabIndex={-1}
        onKeyDown={onRowKeyDown}
        data-notification-id={props.feedId}
        data-notification-departing={leaving ? "" : undefined}
        className="flex items-start gap-2 rounded-lg px-2.5 py-2 outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset has-[:focus-visible]:bg-foreground/5"
      >
        <span
          aria-hidden
          className={cn(
            "mt-1.5 size-1.5 shrink-0 rounded-full bg-info",
            props.read && "invisible",
          )}
        />
        <button
          type="button"
          data-testid={props.testId}
          aria-disabled={leaving}
          aria-labelledby={`${reviewId} ${titleId}`}
          aria-describedby={detailId}
          onClick={leaving ? undefined : props.onReview}
          className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring active:press-scrim"
        >
          <span
            id={titleId}
            className={cn(
              "truncate text-ui-sm",
              props.read
                ? "font-normal text-foreground/85"
                : "font-medium text-foreground",
            )}
          >
            {props.title}
          </span>
          <span
            id={detailId}
            className="truncate text-ui-xs text-muted-foreground"
          >
            {props.detail}
          </span>
          <span id={reviewId} className="text-ui-xs text-muted-foreground">
            Review
          </span>
        </button>
        <div className="flex shrink-0 flex-col items-end gap-1 pt-0.5">
          <span className="text-ui-xs text-muted-foreground tabular-nums">
            {age}
          </span>
          {props.read ? null : (
            <NotificationRowControlButton
              label="Mark read"
              testId={`${props.testId}-mark-read`}
              onClick={onMarkRead}
              isPending={props.isMarkingRead}
            />
          )}
        </div>
      </div>
    </div>
  );
}
