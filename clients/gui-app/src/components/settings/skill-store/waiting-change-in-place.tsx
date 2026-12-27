import { useState, type ReactNode } from "react";
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  isNewSkill,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  changeReviewCompareContext,
  competingHeadings,
} from "./change-review-context";
import { ChangeSummary, DecisionNotes } from "./change-summary";
import { READ_CHANGE_FAILED, whyLine } from "./skill-dialog-words";
import { RowAge } from "./row-age";
import { SkillFilesTab } from "./skill-files-tab";
import { useComparedChange } from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";
import { SourceCompare } from "./source-compare";
import { WaitingAuthors } from "./waiting-authors";

/**
 * What waits on a skill as its review shows it, with nothing to decide: the
 * one change, or each of several under who made it.
 */
export function WaitingChangesInPlace(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
}): ReactNode {
  const { environmentId, skill, changes } = props;
  const several = changes.length > 1;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {changes.map((change) => (
        <section key={change.version} className="flex min-w-0 flex-col gap-2">
          {several ? (
            <h3 className="flex min-w-0 items-center gap-1 font-medium">
              <WaitingAuthors changes={[change]} />
              <span className="shrink-0 text-ui-xs font-normal text-muted-foreground tabular-nums">
                · <RowAge at={change.at} />
              </span>
            </h3>
          ) : null}
          {isNewSkill(skill) ? (
            <NewSkill
              environmentId={environmentId}
              skill={skill}
              change={change}
            />
          ) : (
            <Change
              environmentId={environmentId}
              skill={skill}
              change={change}
              competes={several}
            />
          )}
        </section>
      ))}
    </div>
  );
}

function Change(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** Another change waits on the same skill. */
  readonly competes: boolean;
}): ReactNode {
  const { environmentId, skill, change } = props;
  const [sourceChanges, setSourceChanges] = useState(false);
  const {
    source,
    canCompareSource,
    effectiveSourceChanges,
    beforeVersion,
    headings,
  } = changeReviewCompareContext(skill, change, sourceChanges);
  const compared = useComparedChange({
    environmentId,
    skillId: skill.skillId,
    beforeVersion,
    afterVersion: change.version,
    keepPlaces: source !== null,
  });
  return (
    <>
      <ChangeSummary
        skill={skill}
        change={change}
        compared={compared.kind === "read" ? compared.change : null}
        competes={props.competes}
        takesBackSaid={false}
      />
      {canCompareSource && !props.competes ? (
        <SourceCompare
          sourceChanges={effectiveSourceChanges}
          onChange={setSourceChanges}
        />
      ) : null}
      <SkillVersionComparison
        key={beforeVersion}
        environmentId={environmentId}
        skill={skill}
        compared={compared}
        headings={props.competes ? competingHeadings(skill, change) : headings}
        movedAs="sentence"
        framed
        readFailed={READ_CHANGE_FAILED}
        action={null}
        entryFileWhole={false}
        onSettled={undefined}
      />
    </>
  );
}

/** A new skill is read, not compared. */
function NewSkill(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}): ReactNode {
  const { environmentId, skill, change } = props;
  const { skillId } = skill;
  const version = useSkillVersionQuery(environmentId, skillId, change.version);
  return (
    <>
      <p className="text-muted-foreground wrap-anywhere whitespace-pre-wrap">
        {whyLine(change.reason)}
      </p>
      {skill.reviewer ? (
        <DecisionNotes
          skill={skill}
          change={change}
          inUseWhereMade={skill.mode === "self_evolving"}
          restores={false}
          stopsFollowing={false}
          personal={skill.owner.kind === "user"}
        />
      ) : null}
      <div className="overflow-hidden rounded-md border border-border/60">
        <SkillFilesTab
          environmentId={environmentId}
          skillId={skillId}
          version={version}
          renderText={null}
          drafted={[]}
        />
      </div>
    </>
  );
}
