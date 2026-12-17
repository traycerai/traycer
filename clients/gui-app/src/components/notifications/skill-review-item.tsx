import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useIsPresent } from "motion/react";
import {
  skillReviewFeedId,
  skillReviewRowFeedId,
  type SkillReviewEnvironmentRow,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { skillName } from "@/lib/skill-store/skill-store-answers";
import { authorName, requestLine } from "@/lib/skill-store/skill-store-words";

/**
 * A change waiting for this person's decision, among Needs attention's rows:
 * the skill, what the change does, who asked and when, and Review, which
 * opens its review.
 */
export function SkillReviewItem(props: {
  readonly request: SkillReviewRequest;
  readonly onReview: (request: SkillReviewRequest) => void;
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
    />
  );
}

/**
 * The whole row is the one button, so it is one stop for Tab, Up and Down and
 * one touch target; it is named by its Review and described by the rest. Only
 * a decision removes it: Mark read and Clear act on notifications, and this
 * is none.
 *
 * Needs attention's section still draws its rows while it fades out. A row
 * leaving with it keeps any focus it holds but is marked departing, as a
 * notification row is, so Up and Down step on from it to a live row, and a
 * press no longer opens a change that is already decided. Removed while it
 * holds focus, it hands focus to the center's heading, where a keyboard open
 * lands, so Up and Down still reach the feed; not when the center itself is
 * closing, which takes its heading with it.
 */
function ReviewRow(props: {
  readonly testId: string;
  readonly feedId: string;
  readonly title: string;
  readonly detail: string;
  readonly at: number;
  readonly onReview: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  const labelId = useId();
  const detailId = useId();
  const leaving = !useIsPresent();
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = button.current;
    return () => {
      if (element === null || document.activeElement !== element) return;
      const heading = element
        .closest("[data-notification-center]")
        ?.querySelector<HTMLElement>("[data-notification-center-heading]");
      // Once the removal is committed: by then a closing center has taken the
      // heading out, and focus that moved elsewhere is left where it went.
      queueMicrotask(() => {
        if (
          heading?.isConnected === true &&
          document.activeElement === document.body
        )
          heading.focus();
      });
    };
  }, []);
  return (
    <button
      ref={button}
      type="button"
      data-testid={props.testId}
      data-notification-id={props.feedId}
      data-notification-departing={leaving ? "" : undefined}
      aria-disabled={leaving}
      aria-labelledby={labelId}
      aria-describedby={detailId}
      onClick={leaving ? undefined : props.onReview}
      className="group flex w-full min-w-0 flex-col items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim"
    >
      <span id={detailId} className="flex w-full min-w-0 items-start gap-2">
        <span
          aria-hidden
          className="mt-1.5 size-1.5 shrink-0 rounded-full bg-info"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-ui-sm font-medium text-foreground">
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
  );
}
