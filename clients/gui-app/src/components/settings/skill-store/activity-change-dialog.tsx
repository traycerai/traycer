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
  acceptedFrom,
  runBy,
  runWords,
  type ChangeRun,
  type ChangeView,
} from "@/lib/skill-store/skill-activity";
import type { ActivitySkill } from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import {
  HISTORY_DIFF_HEADINGS,
  READ_CHANGE_FAILED,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import type { OpenOverList } from "./skill-open-selection";
import { useComparedChange } from "./skill-version-change";
import { MovedChips, SkillVersionComparison } from "./skill-version-comparison";

/** What one row tells of a skill, and the skill. */
export interface SkillRun {
  readonly skill: ActivitySkill;
  readonly run: ChangeRun;
}

/** The row View was pressed on, and what it shows of it. */
export interface ViewedChange extends SkillRun {
  readonly view: ChangeView;
}

/**
 * One row: the skill just before it beside the skill as it left it, or only
 * the skill before one that left nothing of it here. Nothing waits, so there is
 * nothing to decide; Open skill opens it while the Skills tab lists it.
 */
export function ActivityChangeDialog(props: {
  readonly environmentId: string;
  readonly viewed: ViewedChange;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { opens } = props;
  const { skill, run, view } = props.viewed;
  const age = useCompactRelativeTime(run[0].at);
  const who = authorName(runBy(run));
  const accepted = acceptedFrom(run);
  const whatAndWho =
    accepted === null
      ? `${runWords(run)} · ${who}`
      : `${accepted} · Accepted by ${who}`;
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
              {whatAndWho} · {age}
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
          {view.after === null ? (
            <WasHere
              environmentId={props.environmentId}
              skill={skill}
              version={view.before}
            />
          ) : (
            <ChangeComparison
              environmentId={props.environmentId}
              skill={skill}
              before={view.before}
              after={view.after}
            />
          )}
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

/** The skill just before the change beside the version the change made. */
function ChangeComparison(props: {
  readonly environmentId: string;
  readonly skill: ActivitySkill;
  readonly before: string | null;
  readonly after: string;
}): ReactNode {
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion: props.before,
    afterVersion: props.after,
    keepPlaces: false,
  });
  return (
    <SkillVersionComparison
      environmentId={props.environmentId}
      skill={props.skill}
      compared={compared}
      headings={HISTORY_DIFF_HEADINGS}
      movedAs="chips"
      readFailed={READ_CHANGE_FAILED}
      action={null}
      entryFileWhole={false}
      onDrawn={undefined}
    />
  );
}

/** A skill removed or moved away: where it applied, and its text as it was. */
function WasHere(props: {
  readonly environmentId: string;
  readonly skill: ActivitySkill;
  readonly version: string;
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
        {HISTORY_DIFF_HEADINGS.before}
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
