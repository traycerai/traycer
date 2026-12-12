import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  skillReviewFeedId,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { skillName } from "@/lib/skill-store/skill-store-answers";
import { requestLine } from "@/lib/skill-store/skill-store-words";

/**
 * A change waiting for this person's decision, in the Needs you group: the
 * skill, who asked and when, and one button, Review. Pressing the row does
 * what Review does. Only a decision removes it: Mark read and Clear act on
 * notifications, and this is none.
 */
export function SkillReviewItem(props: {
  readonly request: SkillReviewRequest;
  readonly onReview: (request: SkillReviewRequest) => void;
}): ReactNode {
  const { request } = props;
  const age = useCompactRelativeTime(request.change.at);
  const review = (): void => props.onReview(request);
  return (
    <div data-testid="skill-review-item" className="flex flex-col gap-1 pb-2">
      <button
        type="button"
        data-notification-id={skillReviewFeedId(request)}
        onClick={review}
        className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2.5 pt-2 pb-1 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim"
      >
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
      </button>
      {/* Under the skill's name: the row's inset, the dot and its gap. */}
      <div className="ps-6">
        <Button type="button" size="xs" onClick={review}>
          Review
        </Button>
      </div>
    </div>
  );
}
