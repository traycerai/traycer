import type { ReactNode } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  activityAuthors,
  activitySummary,
  endsRemoved,
  type ActivityPeriod,
} from "@/lib/skill-store/skill-activity";
import type { ActivitySkill } from "@/lib/skill-store/skill-store-answers";
import { READ_CHANGE_FAILED } from "./skill-dialog-words";
import type { OpenOverList } from "./skill-open-selection";
import { useComparedChange } from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";

/**
 * A skill as it was at the start of the period beside the skill now: one
 * comparison however many changes came between. Nothing waits, so there is
 * nothing to decide; Open skill opens it while the Skills tab lists it.
 */
export function ActivityChangeDialog(props: {
  readonly environmentId: string;
  readonly skill: ActivitySkill;
  readonly period: ActivityPeriod;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { skill, opens } = props;
  const age = useCompactRelativeTime(skill.changes[0].at);
  const earliest = skill.changes[skill.changes.length - 1];
  // Nothing in use here now is a removal only when the period ended with one.
  // A skill that only stopped applying here keeps its text, so it is compared
  // with itself and nothing reads as removed.
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: skill.skillId,
    beforeVersion: earliest.before,
    afterVersion: skill.now ?? (endsRemoved(skill) ? null : earliest.before),
    keepPlaces: false,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* Sized as the review of a change, which shows the same comparison. */}
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex max-h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] min-h-[min(40dvh,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
      >
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {skill.name}
            </DialogTitle>
            <span className="max-w-full text-muted-foreground wrap-anywhere">
              {activitySummary(skill)} · {activityAuthors(skill)} · {age}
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
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          <SkillVersionComparison
            environmentId={props.environmentId}
            skill={skill}
            compared={compared}
            headings={{ before: props.period.then, after: "Now" }}
            movedAs="chips"
            readFailed={READ_CHANGE_FAILED}
            action={null}
            onDrawn={undefined}
          />
        </div>
        <DialogFooter className="flex-row items-center justify-end">
          {opens === null ? null : (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                props.onClose();
                props.onOpen(opens);
              }}
            >
              Open skill
            </Button>
          )}
          <DialogClose asChild>
            <Button type="button">Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
