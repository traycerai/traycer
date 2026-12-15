import type { ReactNode } from "react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useSkillRestore,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { DeletedSkill } from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import type { DeletedSkillsView } from "./skill-list-model";
import { SkillWaitingDot } from "./skill-waiting-dot";

export function DeletedSkillsTab(props: {
  readonly environmentId: string;
  readonly view: DeletedSkillsView;
  readonly onRetry: () => void;
}): ReactNode {
  const { rows, failed } = props.view;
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
  if (rows.length === 0 && failure !== null) return failure;
  return (
    <>
      {failure}
      <div
        aria-label="Deleted skills"
        className="@container/deleted flex flex-col overflow-hidden rounded-lg border border-border/60"
      >
        {rows.length === 0 ? (
          <p className="px-3 py-4 text-ui-sm text-muted-foreground">
            Nothing deleted.
          </p>
        ) : (
          rows.map((row) => (
            <DeletedSkillRow
              key={row.skill.skillId}
              environmentId={props.environmentId}
              {...row}
            />
          ))
        )}
      </div>
    </>
  );
}

function DeletedSkillRow(props: {
  readonly environmentId: string;
  readonly skill: DeletedSkill;
  readonly restore: string | null;
  readonly waiting: boolean;
}): ReactNode {
  const { skill } = props;
  const age = useCompactRelativeTime(skill.deleted.at);
  return (
    // Wide, the name column leaves room for a built-in name beside its mark.
    // The author truncates in its own slot; the age does not. Under 28rem that
    // pair sits under the name, still short of Restore.
    <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-ui-sm first:border-t-0 @min-[28rem]/deleted:grid-cols-[min(16.25rem,45%)_minmax(0,1fr)_auto]">
      <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 font-medium">
        {skill.builtIn ? (
          <>
            <span className="min-w-0 truncate">{skill.name}</span>
            <Badge variant="muted">Built-in</Badge>
          </>
        ) : (
          skill.name
        )}
      </span>
      <span className="col-start-1 row-start-2 flex min-w-0 text-muted-foreground @min-[28rem]/deleted:col-start-2 @min-[28rem]/deleted:row-start-1">
        <span className="min-w-0 truncate">{authorName(skill.deleted.by)}</span>
        <span className="shrink-0 whitespace-nowrap"> · {age}</span>
      </span>
      {props.restore === null && !props.waiting ? null : (
        <span className="col-start-2 row-start-1 row-span-2 flex items-center justify-self-end @min-[28rem]/deleted:col-start-3 @min-[28rem]/deleted:row-span-1">
          {props.restore === null ? (
            <SkillWaitingDot />
          ) : (
            <RestoreButton
              environmentId={props.environmentId}
              skill={skill}
              version={props.restore}
            />
          )}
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
  const restore = useSkillRestore(props.environmentId, props.skill, null);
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
