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
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  activityAuthors,
  activitySummary,
  endsRemoved,
  type ActivityPeriod,
} from "@/lib/skill-store/skill-activity";
import type { ActivitySkill } from "@/lib/skill-store/skill-store-answers";
import { READ_CHANGE_FAILED } from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import type { OpenOverList } from "./skill-open-selection";
import { useComparedChange } from "./skill-version-change";
import { MovedChips, SkillVersionComparison } from "./skill-version-comparison";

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
          <PeriodBody
            environmentId={props.environmentId}
            skill={skill}
            then={props.period.then}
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

/**
 * What View shows under its header. Nothing in use here now is a removal
 * only when the period ended with one. A skill that only stopped applying
 * here shows where it applied and its text at the start of the period.
 */
function PeriodBody(props: {
  readonly environmentId: string;
  readonly skill: ActivitySkill;
  readonly then: string;
}): ReactNode {
  const { skill } = props;
  const before = skill.changes[skill.changes.length - 1].before;
  // Nothing was here at the start of the period and nothing is now, as for a
  // skill created and removed within it: there is no side to show, and the
  // header already says what happened.
  if (before === null && skill.now === null) return null;
  if (skill.now === null && !endsRemoved(skill) && before !== null)
    return (
      <LeftHere
        environmentId={props.environmentId}
        skill={skill}
        version={before}
        then={props.then}
      />
    );
  return (
    <PeriodComparison
      environmentId={props.environmentId}
      skill={skill}
      before={before}
      then={props.then}
    />
  );
}

/** The skill at the start of the period beside the skill now, or beside its removal. */
function PeriodComparison(props: {
  readonly environmentId: string;
  readonly skill: ActivitySkill;
  readonly before: string | null;
  readonly then: string;
}): ReactNode {
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion: props.before,
    afterVersion: props.skill.now,
    keepPlaces: false,
    builtInCopy: false,
  });
  return (
    <SkillVersionComparison
      environmentId={props.environmentId}
      skill={props.skill}
      compared={compared}
      headings={{ before: props.then, after: "Now" }}
      movedAs="chips"
      readFailed={READ_CHANGE_FAILED}
      action={null}
      entryFileWhole={false}
      onDrawn={undefined}
    />
  );
}

/** A skill that stopped applying here: where it applied, and its text as it was then. */
function LeftHere(props: {
  readonly environmentId: string;
  readonly skill: ActivitySkill;
  readonly version: string;
  readonly then: string;
}): ReactNode {
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.version,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {version.data === undefined ? null : (
        <MovedChips
          from={version.data.places}
          to={[]}
          owner={props.skill.owner}
        />
      )}
      <p className="shrink-0 text-ui-xs font-medium text-muted-foreground">
        {props.then}
      </p>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border/60">
        <SkillFilesTab
          environmentId={props.environmentId}
          skillId={props.skill.skillId}
          version={version}
        />
      </div>
    </div>
  );
}
