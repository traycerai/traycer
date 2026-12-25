import { useLayoutEffect, useRef, type ReactNode } from "react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useSkillRestore,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  useTraycerSkillChange,
  useTraycerSkillChanging,
} from "@/hooks/skill-store/use-traycer-skill-mutation";
import type {
  Author,
  DeletedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { RemovedBy } from "./changed-by";
import { focusOpenTab } from "./focus-open-tab";
import { TRAYCER_SKILL_MARK } from "./skill-dialog-words";
import type {
  DeletedRow,
  DeletedSkillsView,
  RemovedTraycerSkill,
} from "./skill-list-model";
import { SkillWaitingDot } from "./skill-waiting-dot";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

export function DeletedSkillsTab(props: {
  readonly environmentId: string;
  readonly view: DeletedSkillsView;
  readonly onRetry: () => void;
}): ReactNode {
  const { rows, traycerSkills, failed } = props.view;
  const name = useConfigurationName();
  const failure = failed ? (
    <TeamReadFailed message={skillsReadFailed(name)} onRetry={props.onRetry} />
  ) : null;
  if (rows === undefined)
    return (
      failure ?? (
        <p role="status" className="flex items-center">
          <MutedAgentSpinner />
        </p>
      )
    );
  const removed = [
    ...rows.map((row) => ({
      at: row.skill.deleted.at,
      row: (
        <DeletedSkillRow
          key={row.skill.skillId}
          environmentId={props.environmentId}
          row={row}
        />
      ),
    })),
    ...traycerSkills.map((skill) => ({
      at: skill.at,
      row: (
        <DeletedTraycerSkillRow
          key={`traycer:${skill.name}`}
          environmentId={props.environmentId}
          skill={skill}
        />
      ),
    })),
  ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  if (removed.length === 0 && failure !== null) return failure;
  return (
    <>
      {failure}
      <div
        aria-label="Deleted skills"
        className="@container/deleted flex flex-col overflow-hidden rounded-lg border border-border/60"
      >
        {removed.length === 0 ? (
          <p className="px-3 py-4 text-ui-sm text-muted-foreground">
            Nothing removed.
          </p>
        ) : (
          removed.map(({ row }) => row)
        )}
      </div>
    </>
  );
}

function DeletedSkillRow(props: {
  readonly environmentId: string;
  readonly row: DeletedRow;
}): ReactNode {
  const { skill, restore, waiting } = props.row;
  return (
    <DeletedRowLayout name={skill.name} removed={skill.deleted} builtIn={false}>
      <RestoreSkill environmentId={props.environmentId} row={props.row} />
      {restore === null && waiting ? (
        <SkillWaitingDot words="A restore is waiting." />
      ) : null}
    </DeletedRowLayout>
  );
}

function DeletedTraycerSkillRow(props: {
  readonly environmentId: string;
  readonly skill: RemovedTraycerSkill;
}): ReactNode {
  const { environmentId, skill } = props;
  const change = useTraycerSkillChange(environmentId, skill.name);
  const changing = useTraycerSkillChanging(environmentId, skill.name);
  const locked = useViewerLock();
  return (
    <DeletedRowLayout
      name={skill.name}
      removed={
        skill.at === null
          ? null
          : {
              by: {
                person: skill.by,
                avatarUrl: null,
                bot: null,
                source: null,
                agent: null,
              },
              at: skill.at,
            }
      }
      builtIn
    >
      {locked === null ? (
        <RestoreAction
          writing={changing}
          pending={change.isPending}
          onRestore={() => change.mutate(true)}
        />
      ) : (
        <LockedRestore reason={locked} />
      )}
    </DeletedRowLayout>
  );
}

function DeletedRowLayout(props: {
  readonly name: string;
  /** Null for one of Traycer's skills that arrived off. */
  readonly removed: { readonly by: Author; readonly at: number } | null;
  readonly builtIn: boolean;
  /** Restore, or why it is not offered. */
  readonly children: ReactNode;
}): ReactNode {
  return (
    // Wide, the name column leaves room for a built-in name beside its mark.
    // The author truncates in its own slot; the age does not. Under 28rem that
    // pair sits under the name, still short of Restore.
    <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-ui-sm first:border-t-0 @min-[28rem]/deleted:grid-cols-[min(16.25rem,45%)_minmax(0,1fr)_auto]">
      <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 font-medium">
        {props.builtIn ? (
          <>
            <span className="min-w-0 truncate">{props.name}</span>
            <Badge variant="muted">{TRAYCER_SKILL_MARK.label}</Badge>
          </>
        ) : (
          props.name
        )}
      </span>
      <span className="col-start-1 row-start-2 flex min-w-0 @min-[28rem]/deleted:col-start-2 @min-[28rem]/deleted:row-start-1">
        {props.removed === null ? null : <RemovedBy {...props.removed} />}
      </span>
      <span className="col-start-2 row-start-1 row-span-2 flex items-center justify-self-end empty:hidden @min-[28rem]/deleted:col-start-3 @min-[28rem]/deleted:row-span-1">
        {props.children}
      </span>
    </div>
  );
}

/**
 * Restore on a removed skill the person may bring back. A viewer may bring
 * back none, so theirs is off on each, except where a restore already waits.
 */
export function RestoreSkill(props: {
  readonly environmentId: string;
  readonly row: DeletedRow;
}): ReactNode {
  const { skill, restore, waiting } = props.row;
  const locked = useViewerLock();
  if (locked !== null)
    return waiting ? null : <LockedRestore reason={locked} />;
  return restore === null ? null : (
    <RestoreButton
      environmentId={props.environmentId}
      skill={skill}
      version={restore}
    />
  );
}

function LockedRestore(props: { readonly reason: string }): ReactNode {
  return (
    <TooltipWrapper
      label={props.reason}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        {...unavailableAria(props.reason)}
        className="aria-disabled:opacity-50"
      >
        Restore
      </Button>
    </TooltipWrapper>
  );
}

/** Brings the skill back on top of its removal; the lists, read again, move it back. */
function RestoreButton(props: {
  readonly environmentId: string;
  readonly skill: DeletedSkill;
  readonly version: string;
}): ReactNode {
  const restore = useSkillRestore(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  return (
    <RestoreAction
      writing={writing}
      pending={restore.isPending}
      onRestore={() =>
        restore.mutate({
          base: props.skill.deleted.version,
          version: props.version,
        })
      }
    />
  );
}

/**
 * Restore. Its row goes once the skill is back, and the button that has the
 * focus with it, so it hands the keyboard to the open tab. While the write is
 * out it is `aria-disabled`, not `disabled`, which would drop the focus.
 */
function RestoreAction(props: {
  readonly writing: boolean;
  readonly pending: boolean;
  readonly onRestore: () => void;
}): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node === document.activeElement) focusOpenTab(node);
    };
  }, []);
  return (
    <Button
      ref={button}
      type="button"
      variant="ghost"
      size="sm"
      aria-disabled={props.writing || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (!props.writing) props.onRestore();
      }}
    >
      Restore
      {props.pending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}
