import type { ReactNode } from "react";
import { XIcon } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useSkillAccept,
  useSkillDecline,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  skillName,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  WAITING_FOR_AN_ADMIN,
  authorName,
} from "@/lib/skill-store/skill-store-words";
import {
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  alreadyInUseLine,
  changeFrom,
  otherChangesLine,
} from "./skill-dialog-words";
import { SkillVersionComparison } from "./skill-version-comparison";

/**
 * One waiting change against the skill's shared copy: Now on the left,
 * Proposed on the right. Its reviewer ends it with Decline or Accept; anyone
 * else sees the same change and can only close it. Close leaves it waiting.
 */
export function SkillChangeReviewDialog(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onClose: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,52rem)] flex-col overflow-hidden sm:max-w-[min(92vw,52rem)]"
      >
        <div className="flex min-w-0 shrink-0 items-center gap-2.5 py-3 ps-4 pe-3">
          <DialogTitle className="min-w-0 truncate">
            {skillName(props.skill)}
          </DialogTitle>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {changeFrom(authorName(props.change.by))} · {age}
          </span>
          <DialogClose asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label="Close"
            >
              <XIcon />
            </Button>
          </DialogClose>
        </div>
        <div className="flex shrink-0 flex-col gap-1 px-4 pb-3">
          <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
            {props.change.reason}
          </p>
          {/* What a choice does, before the person makes it. Only the
              reviewer has a choice. */}
          {props.skill.reviewer ? (
            <DecisionNotes skill={props.skill} change={props.change} />
          ) : null}
        </div>
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          <SkillVersionComparison
            environmentId={props.environmentId}
            skill={props.skill}
            beforeVersion={props.skill.shared}
            afterVersion={props.change.version}
            headings={REVIEW_DIFF_HEADINGS}
            readFailed={READ_CHANGE_FAILED}
            action={null}
          />
        </div>
        {props.skill.reviewer ? (
          <ReviewerFooter
            environmentId={props.environmentId}
            skill={props.skill}
            change={props.change}
            onClose={props.onClose}
          />
        ) : (
          <DialogFooter className="flex-row items-center">
            <span className="min-w-0 flex-1 text-ui-xs text-muted-foreground">
              {WAITING_FOR_AN_ADMIN}
            </span>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Close
              </Button>
            </DialogClose>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A change made where the skill is not frozen is already in use there, and a
 * decision settles every change waiting on the skill, not only this one.
 */
function DecisionNotes(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}): ReactNode {
  const otherCount = props.skill.waiting.length - 1;
  return (
    <>
      {props.skill.frozen ? null : (
        <p className="text-muted-foreground">
          {alreadyInUseLine(props.change.environment)}
        </p>
      )}
      {otherCount === 0 ? null : (
        <p className="text-muted-foreground">{otherChangesLine(otherCount)}</p>
      )}
    </>
  );
}

/** Either choice closes the review, and so does one that came too late. */
function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onClose: () => void;
}): ReactNode {
  const accept = useSkillAccept(
    props.environmentId,
    props.skill,
    props.change,
    props.onClose,
  );
  const decline = useSkillDecline(
    props.environmentId,
    props.skill,
    props.onClose,
  );
  const deciding = accept.isPending || decline.isPending;
  return (
    <DialogFooter className="flex-row justify-end">
      <Button
        type="button"
        variant="outline"
        disabled={deciding}
        onClick={() => decline.mutate()}
      >
        {decline.isPending ? <MutedAgentSpinner /> : null}
        Decline
      </Button>
      <Button type="button" disabled={deciding} onClick={() => accept.mutate()}>
        {accept.isPending ? <MutedAgentSpinner /> : null}
        Accept
      </Button>
    </DialogFooter>
  );
}
