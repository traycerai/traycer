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
import type { ChangeView } from "@/lib/skill-store/skill-activity";
import type { ActivitySkill } from "@/lib/skill-store/skill-store-answers";
import { RestoreSkill } from "./restore-skill";
import { READ_CHANGE_FAILED, type DiffHeadings } from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import type { DeletedRow } from "./skill-list-model";
import type { OpenOverList } from "./skill-open-selection";
import { useComparedChange } from "./skill-version-change";
import { MovedChips, SkillVersionComparison } from "./skill-version-comparison";

type ViewedSkill = Pick<ActivitySkill, "skillId" | "name" | "owner">;

/** The row that was pressed, and what it opens on. */
export interface ViewedChange {
  readonly skill: ViewedSkill;
  /** What happened and who did it, said beside the skill's name. */
  readonly said: string;
  readonly at: number;
  readonly view: ChangeView;
  readonly headings: DiffHeadings;
  /** The deletion that kept the skill away when it was pressed, by its version; null where the row was not that. */
  readonly deletion: string | null;
}

/**
 * One row: the skill just before it beside the skill as it left it, or only
 * the skill before one that left nothing of it here. Nothing waits, so there is
 * nothing to decide; Open skill opens it while Shared lists it, and Restore
 * brings it back while it is deleted.
 */
export function HistoryChangeDialog(props: {
  readonly environmentId: string;
  readonly viewed: ViewedChange;
  /** The skill, while what is viewed is why it is not here; else null. */
  readonly stillDeleted: DeletedRow | null;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { opens, stillDeleted } = props;
  const { skill, view, headings } = props.viewed;
  const age = useCompactRelativeTime(props.viewed.at);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* One height, as the review of a change, which shows the same comparison.
          Else the box moves under the pointer when the text arrives and with
          each file chosen. */}
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
      >
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {skill.name}
            </DialogTitle>
            <span className="max-w-full text-muted-foreground wrap-anywhere">
              {props.viewed.said} · {age}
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
              heading={headings.before}
            />
          ) : (
            <ChangeComparison
              environmentId={props.environmentId}
              skill={skill}
              before={view.before}
              after={view.after}
              headings={headings}
            />
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-end">
          {stillDeleted === null ? null : (
            <RestoreSkill
              environmentId={props.environmentId}
              row={stillDeleted}
            />
          )}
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
  readonly skill: ViewedSkill;
  readonly before: string | null;
  readonly after: string;
  readonly headings: DiffHeadings;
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
      headings={props.headings}
      movedAs="chips"
      readFailed={READ_CHANGE_FAILED}
      action={null}
      entryFileWhole={false}
      onSettled={undefined}
    />
  );
}

/** A skill removed or moved away: where it applied, and its text as it was. */
function WasHere(props: {
  readonly environmentId: string;
  readonly skill: ViewedSkill;
  readonly version: string;
  readonly heading: string;
}): ReactNode {
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.version,
  );
  const files = (
    <SkillFilesTab
      environmentId={props.environmentId}
      skillId={props.skill.skillId}
      version={version}
      renderText={null}
    />
  );
  // Alone until it is read: where the skill applied comes with it, and would
  // push down whatever stood below its place.
  if (version.data === undefined) return files;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <MovedChips
        from={version.data.places}
        to={[]}
        owner={props.skill.owner}
      />
      <p className="shrink-0 text-ui-xs font-medium text-muted-foreground">
        {props.heading}
      </p>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border/60">
        {files}
      </div>
    </div>
  );
}
