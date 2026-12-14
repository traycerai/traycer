import { useId, type ReactNode } from "react";
import {
  skillReviewFeedId,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { skillName } from "@/lib/skill-store/skill-store-answers";
import { requestLine } from "@/lib/skill-store/skill-store-words";

/**
 * A change waiting for this person's decision, in the Needs you group: the
 * skill, who asked and when, and Review. The whole row is the one button, so
 * it is one stop for Tab, Up and Down and one touch target; it is named by
 * its Review and described by the rest. Only a decision removes it: Mark read
 * and Clear act on notifications, and this is none.
 */
export function SkillReviewItem(props: {
  readonly request: SkillReviewRequest;
  readonly onReview: (request: SkillReviewRequest) => void;
}): ReactNode {
  const { request } = props;
  const age = useCompactRelativeTime(request.change.at);
  const labelId = useId();
  const detailId = useId();
  return (
    <button
      type="button"
      data-testid="skill-review-item"
      data-notification-id={skillReviewFeedId(request)}
      aria-labelledby={labelId}
      aria-describedby={detailId}
      onClick={() => props.onReview(request)}
      className="group flex w-full min-w-0 flex-col items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim"
    >
      <span id={detailId} className="flex w-full min-w-0 items-start gap-2">
        <span
          aria-hidden
          className="mt-1.5 size-1.5 shrink-0 rounded-full bg-info"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {skillName(request.skill)}
          </span>
          <span className="truncate text-ui-xs text-muted-foreground">
            {requestLine(request.change)}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-ui-xs text-muted-foreground tabular-nums">
          {age}
        </span>
      </span>
      {/* Drawn as the board's Review button, under the skill's name: the dot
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
