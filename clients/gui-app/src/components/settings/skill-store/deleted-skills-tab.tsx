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
import type {
  DeletedSkill,
  ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import { SkillWaitingDot } from "./skill-waiting-dot";

/**
 * The Deleted tab: removed skills, newest first, with Restore where this
 * person can bring one back. A read that fails keeps the last list on screen;
 * the failure is said only when there is nothing to show.
 */
export function DeletedSkillsTab(props: {
  readonly environmentId: string;
  readonly deleted: UseQueryResult<readonly DeletedSkill[]>;
  readonly skills: readonly ListedSkill[] | undefined;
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
  const waitingSkillIds = new Set(
    props.skills?.flatMap((skill) =>
      skill.waiting.length === 0 ? [] : [skill.skillId],
    ),
  );
  return (
    <div
      aria-label="Deleted skills"
      className="@container/deleted flex flex-col overflow-hidden rounded-lg border border-border/60"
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
            waiting={waitingSkillIds.has(skill.skillId)}
          />
        ))
      )}
    </div>
  );
}

function DeletedSkillRow(props: {
  readonly environmentId: string;
  readonly skill: DeletedSkill;
  readonly waiting: boolean;
}): ReactNode {
  const { skill } = props;
  const age = useCompactRelativeTime(skill.deleted.at);
  let action: ReactNode = null;
  if (skill.restore !== null) {
    action = (
      <RestoreButton
        environmentId={props.environmentId}
        skill={skill}
        version={skill.restore}
      />
    );
  } else if (props.waiting) {
    action = <SkillWaitingDot />;
  }
  return (
    // Wide, the name column matches the Skills tab. The author truncates in
    // its own slot; the age does not. Under 28rem that pair sits under the
    // name, still short of Restore.
    <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-ui-sm first:border-t-0 @min-[28rem]/deleted:grid-cols-[min(12rem,35%)_minmax(0,1fr)_auto]">
      <span className="col-start-1 row-start-1 min-w-0 truncate font-medium">
        {skill.name}
      </span>
      <span className="col-start-1 row-start-2 flex min-w-0 text-muted-foreground @min-[28rem]/deleted:col-start-2 @min-[28rem]/deleted:row-start-1">
        <span className="min-w-0 truncate">{authorName(skill.deleted.by)}</span>
        <span className="shrink-0 whitespace-nowrap"> · {age}</span>
      </span>
      {action === null ? null : (
        <span className="col-start-2 row-start-1 row-span-2 flex items-center justify-self-end @min-[28rem]/deleted:col-start-3 @min-[28rem]/deleted:row-span-1">
          {action}
        </span>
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
