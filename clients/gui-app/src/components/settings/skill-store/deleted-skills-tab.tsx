import type { ReactNode } from "react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useDeletedSkillsQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillRestoreDeleted,
  type RestorableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { DeletedSkill } from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";

/** The Deleted tab: removed skills, newest first, with Restore where this person can bring one back. */
export function DeletedSkillsTab(props: {
  readonly environmentId: string;
}): ReactNode {
  const deleted = useDeletedSkillsQuery(props.environmentId);
  const name = useConfigurationName();
  if (deleted.isPending)
    return (
      <p role="status" className="flex items-center">
        <MutedAgentSpinner />
      </p>
    );
  if (deleted.isError)
    return (
      <TeamReadFailed
        message={skillsReadFailed(name)}
        onRetry={() => void deleted.refetch()}
      />
    );
  return (
    <div
      aria-label="Deleted skills"
      className="flex flex-col overflow-hidden rounded-lg border border-border/60"
    >
      {deleted.data.length === 0 ? (
        <p className="px-3 py-4 text-ui-sm text-muted-foreground">
          Nothing deleted.
        </p>
      ) : (
        deleted.data.map((skill) => (
          <DeletedSkillRow
            key={skill.skillId}
            environmentId={props.environmentId}
            skill={skill}
          />
        ))
      )}
    </div>
  );
}

function DeletedSkillRow(props: {
  readonly environmentId: string;
  readonly skill: DeletedSkill;
}): ReactNode {
  const { skill } = props;
  const age = useCompactRelativeTime(skill.deleted.at);
  return (
    <div className="flex min-h-10 items-center gap-4 border-t border-border/60 px-3 py-1.5 text-ui-sm first:border-t-0">
      <span className="min-w-0 flex-1 truncate font-medium sm:flex-none sm:basis-1/3">
        {skill.name}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {authorName(skill.deleted.by)} · {age}
      </span>
      {skill.restore === null ? null : (
        <RestoreButton
          environmentId={props.environmentId}
          skill={{ ...skill, restore: skill.restore }}
        />
      )}
    </div>
  );
}

/** Restore needs nothing more once written: the lists, read again, move the skill back. */
function restoreDone(): void {}

function RestoreButton(props: {
  readonly environmentId: string;
  readonly skill: RestorableSkill;
}): ReactNode {
  const restore = useSkillRestoreDeleted(
    props.environmentId,
    props.skill,
    restoreDone,
  );
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={restore.isPending}
      onClick={() => restore.mutate()}
    >
      Restore
      {restore.isPending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}
