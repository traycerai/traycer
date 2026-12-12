import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useSkillRestore,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { DeletedSkill } from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";

/**
 * The Deleted tab: removed skills, newest first, with Restore where this
 * person can bring one back. A read that fails keeps the last list on screen;
 * the failure is said only when there is nothing to show.
 */
export function DeletedSkillsTab(props: {
  readonly environmentId: string;
  readonly deleted: UseQueryResult<readonly DeletedSkill[]>;
}): ReactNode {
  const { deleted } = props;
  const name = useConfigurationName();
  if (deleted.data === undefined) {
    if (deleted.isError)
      return (
        <TeamReadFailed
          message={skillsReadFailed(name)}
          onRetry={() => void deleted.refetch()}
        />
      );
    return (
      <p role="status" className="flex items-center">
        <MutedAgentSpinner />
      </p>
    );
  }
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
    // The Skills tab's name column, so a removed skill's name sits where it did.
    <div className="grid min-h-10 grid-cols-[min(12rem,35%)_minmax(0,1fr)_auto] items-center gap-x-4 border-t border-border/60 px-3 py-1.5 text-ui-sm first:border-t-0">
      <span className="min-w-0 truncate font-medium">{skill.name}</span>
      <span className="min-w-0 truncate text-muted-foreground">
        {authorName(skill.deleted.by)} · {age}
      </span>
      {skill.restore === null ? null : (
        <RestoreButton
          environmentId={props.environmentId}
          skill={skill}
          version={skill.restore}
        />
      )}
    </div>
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
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={writing}
      onClick={() =>
        restore.mutate({
          base: props.skill.deleted.version,
          version: props.version,
        })
      }
    >
      Restore
      {restore.isPending ? <MutedAgentSpinner /> : null}
    </Button>
  );
}
