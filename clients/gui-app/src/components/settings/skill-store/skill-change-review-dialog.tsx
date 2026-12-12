import { useState, type ReactNode } from "react";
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
  WIDENED_REASON,
  useSkillSettle,
  useSkillWriteOnItsWay,
  type SkillSettlement,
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
  ACCEPTING_RESTORES,
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  alreadyInUseLine,
  changeFrom,
  otherChangesLine,
} from "./skill-dialog-words";
import {
  SkillVersionComparison,
  movesOnly,
  useComparedChange,
  type VersionChange,
} from "./skill-version-comparison";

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
  const compared = useComparedChange(
    props.environmentId,
    props.skill.skillId,
    props.skill.shared,
    props.change.version,
  );
  const [drawn, setDrawn] = useState(false);
  const failedRead = compared.kind === "failed";
  const [failedReadSeen, setFailedReadSeen] = useState(false);
  if (failedRead !== failedReadSeen) {
    setFailedReadSeen(failedRead);
    // Retry replaces the failed versions before the new comparison is drawn.
    // Readiness from the draw before that failure would enable Accept and
    // Decline on the spinner. A later file, after a completed draw, never
    // leaves a failed read, so that decision stays.
    if (failedReadSeen) setDrawn(false);
  }
  // A re-read that fails replaces the comparison drawn before it.
  const shown = drawn && compared.kind === "read";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* As tall as the change, up to most of the window; never so short
          that it jumps while the change is read and drawn. */}
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex max-h-[min(86dvh,calc(100dvh-2rem))] min-h-[40dvh] w-[min(92vw,52rem)] flex-col overflow-hidden sm:max-w-[min(92vw,52rem)]"
      >
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {skillName(props.skill)}
            </DialogTitle>
            {/* A long title takes this line. The byline wraps under it whole,
                so the age is not the part that gets cut. */}
            <span className="max-w-full text-muted-foreground wrap-anywhere">
              {changeFrom(authorName(props.change.by))} · {age}
            </span>
          </div>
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
          {/* The Skills page's own widening records a fixed reason, which
              History keeps; the move line below says it here. */}
          {widenedFromSkillsPage(props.change) ? null : (
            <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
              {props.change.reason}
            </p>
          )}
          {/* What a choice does, before the person makes it. Only the
              reviewer has a choice. */}
          {props.skill.reviewer ? (
            <DecisionNotes
              skill={props.skill}
              change={props.change}
              compared={compared.kind === "read" ? compared.change : null}
            />
          ) : null}
        </div>
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          <SkillVersionComparison
            environmentId={props.environmentId}
            skill={props.skill}
            compared={compared}
            headings={REVIEW_DIFF_HEADINGS}
            readFailed={READ_CHANGE_FAILED}
            action={null}
            onDrawn={() => setDrawn(true)}
          />
        </div>
        {props.skill.reviewer ? (
          <ReviewerFooter
            environmentId={props.environmentId}
            skill={props.skill}
            change={props.change}
            shown={shown}
            onClose={props.onClose}
          />
        ) : (
          <DialogFooter showCloseButton className="flex-row items-center">
            <span className="min-w-0 flex-1 text-ui-xs text-muted-foreground">
              {WAITING_FOR_AN_ADMIN}
            </span>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A person's widening from the Skills page, which records the fixed reason and no bot. */
function widenedFromSkillsPage(change: WaitingChange): boolean {
  return change.reason === WIDENED_REASON && change.by.bot === null;
}

/**
 * A change made where the skill is not frozen is already in use there, and a
 * decision settles every change waiting on the skill, not only this one.
 * Accepting a live proposal of a skill that was removed brings it back. What
 * depends on the change itself waits until both versions are read, and a
 * change that only moves the skill, as a widening does, gets no line about
 * use: declining it moves the skill back rather than removing it.
 */
function DecisionNotes(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** What the change does against the shared copy; null until both are read. */
  readonly compared: VersionChange | null;
}): ReactNode {
  const otherCount = props.skill.waiting.length - 1;
  const { compared } = props;
  return (
    <>
      {props.skill.frozen || compared === null || movesOnly(compared) ? null : (
        <p className="text-muted-foreground">
          {alreadyInUseLine(props.change.environment)}
        </p>
      )}
      {otherCount === 0 ? null : (
        <p className="text-muted-foreground">{otherChangesLine(otherCount)}</p>
      )}
      {/* A waiting removal does not restore, and a skill never shared has
          nothing to restore. */}
      {compared !== null && compared.restores && !props.change.gone ? (
        <p className="text-muted-foreground">{ACCEPTING_RESTORES}</p>
      ) : null}
    </>
  );
}

/**
 * Decline and Accept, once the change is on screen: nobody settles a change
 * they have not been shown, so a comparison that cannot be drawn leaves both
 * off. Either choice closes the review, and so does one that came too late;
 * while any write on the skill is on its way, neither can be pressed.
 */
function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The comparison has been drawn, and its versions are still the ones read. */
  readonly shown: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const settle = useSkillSettle(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const choose = (settlement: SkillSettlement): void => {
    settle.mutate(settlement, { onSuccess: props.onClose });
  };
  const pending = settle.isPending ? settle.variables.choice : null;
  return (
    <DialogFooter className="flex-row justify-end">
      <Button
        type="button"
        variant="outline"
        disabled={!props.shown || writing}
        onClick={() => choose({ choice: "decline" })}
      >
        {pending === "decline" ? <MutedAgentSpinner /> : null}
        Decline
      </Button>
      <Button
        type="button"
        disabled={!props.shown || writing}
        onClick={() => choose({ choice: "accept", change: props.change })}
      >
        {pending === "accept" ? <MutedAgentSpinner /> : null}
        Accept
      </Button>
    </DialogFooter>
  );
}
