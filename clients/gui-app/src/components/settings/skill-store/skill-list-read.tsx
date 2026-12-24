import type { ReactNode } from "react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";

/**
 * A tab drawn from the environment's list: `children`, null while there is no
 * list to draw. A read that fails keeps the last list on screen, with what is
 * open over it, and is said above it; with no list yet it is said alone.
 */
export function SkillListRead(props: {
  readonly environmentName: string;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const failure = props.failed ? (
    <TeamReadFailed
      message={skillsReadFailed(props.environmentName)}
      onRetry={props.onRetry}
    />
  ) : null;
  if (props.children !== null)
    return (
      <div className="flex flex-col gap-4">
        {failure}
        {props.children}
      </div>
    );
  return (
    failure ?? (
      <p
        role="status"
        className="flex items-center gap-2 text-ui-sm text-muted-foreground"
      >
        <MutedAgentSpinner />
        Loading…
      </p>
    )
  );
}
